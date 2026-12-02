# Background Service Implementation Plan

Goal: Run sl-monitor in the background by default with debug disabled.

Architecture: The CLI spawns a detached Node process, redirects output to the user log directory, and waits for an IPC ready message. A per-user state file records PID and a random instance ID. Health checks verify that identity before stopping the managed process. Foreground/debug flags remain available.

Scope: User background process, not Windows Service or systemd registration; no automatic boot start or crash restart.

- [x] Add a failing lifecycle integration test using an isolated home and database.
- [x] Implement CLI start/stop/restart/status, readiness, state and logs.
- [x] Disable request logging by default, enable debug explicitly.
- [x] Build, run lifecycle tests, sync production package, verify package contents.
- [x] Document commands and runtime behavior.

Validation: TypeScript build passed. Lifecycle tests passed against both the staged production package and its extracted npm tarball, including debug opt-in, duplicate start, restart, stop, refusal to kill an unverified PID, and port-conflict startup failure. Package contents test passed. Dependencies were reused from the workspace. No registry publication was performed.
