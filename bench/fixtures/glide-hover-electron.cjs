// Executed only by an already installed Electron, from the architect's live runner.
const { app, BrowserWindow } = require('electron');
let window;
app.whenReady().then(() => {
  window = new BrowserWindow({ width:600, height:360, x:100, y:200, show:false,
    webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false} });
  window.loadURL('data:text/html,' + encodeURIComponent('<title>GPH2 electron</title><style>button:hover{background:red}</style><button id="gph2-hover" title="GPH2 Electron tooltip">GPH2 Electron hover</button>'));
  window.showInactive();
});
process.stdin.resume(); process.stdin.on('end', () => app.quit());
