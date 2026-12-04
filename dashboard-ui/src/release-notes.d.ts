// Bundled at build time by dashboard-ui/release-notes.ts (#1002).
declare module 'virtual:release-notes' {
  const releases: import('./public/updates').Release[]
  export default releases
}
