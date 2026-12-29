// GT1 case 4: one locked enrollment in its own process against a temp home. Prints the outcome only.
const [home, app, team] = process.argv.slice(2);
const { enrollPreapprovedTeamAsync } = await import('../../plugins/sleight/lib/preapproved.mjs');
try { process.stdout.write(await enrollPreapprovedTeamAsync(app, team, { home })); }
catch { process.stdout.write('refused'); }
