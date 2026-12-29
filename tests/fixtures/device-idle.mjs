export const deviceClock = read => ({
  IOServiceMatching: name => name, IOServiceGetMatchingService: () => 1,
  IORegistryEntryCreateCFProperty: () => read() * 1e9, IOObjectRelease() {},
});
export const quietDevice = deviceClock(() => 3600);
