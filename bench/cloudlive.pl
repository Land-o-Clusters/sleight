# Stock macOS Perl supervises the bootstrap before Node exists.
use strict;
use warnings;
use Cwd qw(getcwd);
use File::Temp qw(tempdir);
use File::Path qw(remove_tree);
use JSON::PP qw(encode_json);
use POSIX qw(setpgid WNOHANG);
use Time::HiRes qw(clock_gettime CLOCK_MONOTONIC sleep);

my ($deadline, $grace, $stop, $stage, $dry, $version_file, $dead_node);
my $overall = 1800;
my $installer = 600;
sub now { clock_gettime(CLOCK_MONOTONIC) }

# Each step has a new process group. Give Node time to abort the driver,
# collect the fixture and release its lock before removing either executable.
sub step {
    my ($label, $seconds, @cmd) = @_;
    $stage = $label;
    if ($dry) { print "  @cmd\n"; return }
    die "cancelled\n" if $stop;
    my $end = now() + $seconds;
    my $pid = fork();
    die "fork failed\n" unless defined $pid;
    if (!$pid) {
        $SIG{$_} = 'DEFAULT' for qw(INT TERM HUP);
        defined setpgid(0, 0) or POSIX::_exit(126);
        if ($label eq 'version') { open STDOUT, '>', $version_file or POSIX::_exit(126) }
        exec {$cmd[0]} @cmd or POSIX::_exit(127);
    }
    setpgid($pid, $pid); # The child may already have set its group and exec'd.
    my ($force, $killed);
    while (1) {
        my $done = waitpid($pid, WNOHANG);
        next if $done < 0 && $!{EINTR};
        die "wait failed\n" if $done < 0;
        if ($done) {
            my $status = $?;
            $dead_node = $pid if $label eq 'node' && ($status & 127);
            if ($force) { kill 'KILL', -$pid; die "interrupted\n" }
            die "signal " . ($status & 127) . "\n" if $status & 127;
            die "exit " . ($status >> 8) . "\n" if $status;
            return;
        }
        my $time = now();
        # Reserve the last 30 seconds of the overall budget for teardown.
        $stop ||= 124 if $time >= $end || $time >= $deadline - $grace;
        if ($stop && !$force) {
            kill 'TERM', -$pid;
            $force = $time + $grace;
        } elsif ($killed) {
            die "process group collection unconfirmed\n" if $time >= $killed + 1;
        } elsif ($force && ($time >= $force || $time >= $deadline)) {
            kill 'KILL', -$pid;
            $killed = $time;
        }
        sleep 0.05;
    }
}

sub supervise {
    my ($dir, $budget, $body, $reap) = @_;
    my $cwd = getcwd();
    $grace = $budget < 300 ? $budget / 10 : 30;
    $stop = $dead_node = undef;
    # Leave room for a bounded dead-owner check if Node needs SIGKILL.
    $deadline = now() + $budget - ($reap ? 6 : 0);
    local $SIG{TERM} = sub { $stop ||= 143 };
    local $SIG{HUP}  = sub { $stop ||= 129 };
    local $SIG{INT}  = sub { $stop ||= 130 };
    my $ok = eval { $body->(); 1 };
    my $error = $@;
    chdir $cwd or die "checkout unavailable\n";
    if ($dead_node && $reap) {
        my ($original, $failed_stage) = ($stop, $stage);
        $stop = undef;
        $deadline = now() + 4;
        $grace = 1;
        eval { $reap->($dead_node); 1 } or warn "Cloud lock recovery unconfirmed\n";
        ($stop, $stage) = ($original, $failed_stage);
    }
    # Also covers an abruptly killed Node that missed its finally.
    remove_tree("$dir/config", { error => \my $errors });
    if (@$errors) { $stop ||= 1; $stage = 'config cleanup' }
    remove_tree("$dir/bootstrap");
    return 0 if $ok && !$stop;
    # Never include command output, argv or environment in the fallback.
    if (!-e "$dir/result.json") {
        my $reason = $stop ? ($stop == 124 ? 'deadline exceeded' : 'cancelled by signal') : $error;
        chomp $reason;
        my $json = encode_json({ passed => JSON::PP::false, result => "$dir/result.json", stage => $stage, error => $reason,
            total_cost_usd => undef, cost_usd => undef, reported_cost_usd => undef });
        open my $fh, '>', "$dir/result.json" or die "cannot write failure receipt\n";
        print $fh "$json\n";
        close $fh;
        print "$json\n";
    }
    return $stop || 1;
}

sub main {
    $| = 1;
    umask 0077;
    my $repo = getcwd();
    $dry = @ARGV == 1 && $ARGV[0] eq '--dry-run';
    my $key = delete $ENV{ANTHROPIC_API_KEY};
    return 64 unless $dry || (@ARGV == 1 && $ARGV[0] eq '--live' && ($key // '') =~ /\Ask-ant-[A-Za-z0-9_-]+\z/);
    my $dir = $dry ? '/private/tmp/sleight-cloud.XXXXXX' : tempdir('/private/tmp/sleight-cloud.XXXXXX');
    my $home = "$dir/bootstrap";
    my $node = 'node-v26.12.1-darwin-arm64';
    my $base = 'https://nodejs.org/dist/v26.12.1';
    my $bin = "$home/$node/bin";
    my $claude = "$home/.local/bin/claude";
    my $version = '2.1.352';
    $version_file = "$home/version";
    my %proxy;
    for my $name (qw(HTTP_PROXY HTTPS_PROXY http_proxy https_proxy)) {
        $proxy{$name} = $ENV{$name} if defined $ENV{$name};
    }
    my %seen;
    my $direct = join ',', grep { length && !$seen{$_}++ }
        ('localhost', '127.0.0.1', '::1', '169.254.0.0/16', '10.112.0.1', '.local',
         map { split /,/, ($ENV{$_} // '') } qw(NO_PROXY no_proxy));
    $proxy{NO_PROXY} = $proxy{no_proxy} = $direct;
    return 64 if grep { /sk-ant-/ } values %proxy;
    my @curl = ('/usr/bin/curl', '-qfsSL', '--connect-timeout', 30, '--max-time', 600,
        '--speed-limit', 1000, '--speed-time', 60, '--retry', 4, '--retry-delay', 3, '--retry-all-errors');
    my $body = sub {
        $stage = 'bootstrap';
        {
            local %ENV = (%proxy, HOME => $home, PATH => "$bin:/usr/bin:/bin:/usr/sbin:/sbin", DISABLE_AUTOUPDATER => 1);
            unless ($dry) { mkdir $home and chdir $home or die "bootstrap directory unavailable\n" }
            step('Node download', 600, @curl, "$base/$node.tar.gz", '-o', "$node.tar.gz");
            step('checksums', 600, @curl, "$base/SHASUMS256.txt", '-o', 'SHASUMS256.txt');
            step('verify Node', 60, '/bin/bash', '-o', 'pipefail', '-c',
                qq{/usr/bin/grep -F "  $node.tar.gz" SHASUMS256.txt | /usr/bin/shasum -a 256 -c -});
            step('extract Node', 120, '/usr/bin/tar', '-xzf', "$node.tar.gz");
            step('installer download', 600, @curl, 'https://claude.ai/install.sh', '-o', 'install.sh');
            step('installer', $installer, '/bin/bash', 'install.sh', $version);
            step('version', 30, $claude, '--version');
            unless ($dry) {
                open my $fh, '<', $version_file or die "version unavailable\n";
                (readline($fh) // '') =~ /^\Q$version\E(?:\s|$)/ or die "Claude Code version mismatch\n";
                chdir $repo or die "checkout unavailable\n";
            }
        }
        local @ENV{keys %proxy} = values %proxy;
        local $ENV{ANTHROPIC_API_KEY} = $key unless $dry;
        step('node', $overall, "$bin/node", "$repo/bench/cloudlive.mjs", $dir, $claude);
    };
    if ($dry) {
        print "checkout=$repo run=$dir (private temporary directory)\n";
        print "Bootstrap HOME, PATH, DISABLE_AUTOUPDATER and HTTP(S) proxy only, loopback bypassed. Limits: installer ${installer}s, overall ${overall}s including 30s cleanup.\n";
        $body->();
        print "Drop ANTHROPIC_AUTH_TOKEN, CLAUDE_CODE_OAUTH_TOKEN and all host CLAUDE*. Pass ANTHROPIC_API_KEY by environment only.\n";
        print "Acquire /tmp/sleight-live.lock. Check /tmp/sleight-hold and authorization via pgrep and osascript bench/real-permission.js.\n";
        print "Prepare Glide, abort discovery at init, run once with bench/approve.mjs and bench/deny-approval.mjs hooks.\n";
        print "Open the fixture with /usr/bin/open -g -a TextEdit. Grade file and window before osascript bench/cloudlive-stop.js signals the owned process.\n";
        print "Price modelUsage via runCost, preserve the CLI figure, release the lock and remove config and bootstrap.\n";
        open my $plan, '<', "$repo/bench/cloudlive-plan.json" or die "plan unavailable\n";
        print while <$plan>;
        return 0;
    }
    print "run=$dir\n";
    return supervise($dir, $overall, $body, sub {
        step('dead owner check', 3, "$bin/node", "$repo/bench/cloudlive.mjs", '--reap', shift);
    });
}

exit main() unless caller;
1;
