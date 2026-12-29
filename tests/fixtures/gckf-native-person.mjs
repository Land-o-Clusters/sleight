// Shared by the gckf-native-person*.test.mjs files.

export const darwin = { skip: process.platform !== 'darwin', timeout: 600000 };
export const table = rows => rows.map(row => `${row.pass === true ? 'pass' : row.pass === false ? 'FAIL' : 'absent'} ${row.property} ${row.name} ${row.detail}`).join('\n');
