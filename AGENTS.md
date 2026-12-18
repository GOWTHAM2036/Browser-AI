# Aria desktop builds

- Keep one user-facing Windows development executable at `src-tauri/target/debug/aria.exe`. Rebuild it in place and use that same path for launch links. Do not create versioned or feature-named copies such as `aria-vision.exe`.
- If Windows locks the running executable, ask the user to close Aria after saving their work. Retry the build at the same path. Do not force-close the app or create a second executable to work around the lock.
- After each successful desktop build, verify the new `aria.exe` exists and works before moving obsolete, confirmed Aria development app copies in the same directory to the Recycle Bin. Check for running copies and shortcuts first. Update any Aria shortcuts that point to an obsolete copy to use the verified executable.
- Never remove the last working build after a failed update. Leave unrelated executables, build dependencies, release packages, browser profiles, and user data untouched.
- Verify only the canonical Aria development app remains. Report any cleanup that could not be completed.