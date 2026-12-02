# Windows Autostart Implementation Plan

Goal: Support opt-in current-user Windows sign-in startup while keeping debug disabled.

Architecture: Register a single HKCU Run value pointing to a hidden PowerShell wrapper in the user configuration directory. The wrapper uses absolute Node and package paths to invoke the existing background CLI; no PATH dependency. Provide enable, disable and status. Use current-user configuration and existing service deduplication. This is logon startup, not a pre-login system service.

- [x] Add failing tests for startup configuration and registration lifecycle.
- [x] Implement Windows registry adapter, safe quoting and hidden wrapper.
- [x] Add CLI routing and publishing file lists.
- [x] Validate generated wrapper, service lifecycle and staged npm package.
- [x] Document startup trigger, opt-in commands, logs and uninstall cleanup.

Validation: The staged package and extracted npm tarball passed autostart tests (adapter registration lifecycle, quoted/non-ASCII path syntax, actual hidden PowerShell wrapper launch, verified health PID/instance, default debug off), background lifecycle tests and npm contents checks. Real HKCU startup settings were not changed and no actual reboot/logon event was performed. No npm registry publication was performed.
