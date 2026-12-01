PDF Text Editor — Install

Requirements
  • Apple Silicon Mac (M1 or newer)
  • macOS 15 (Sequoia) or later

Install
  1. Drag "PDF Text Editor" onto the Applications folder in this window.

  2. First launch only — the app is not signed with a paid Apple Developer
     certificate, so macOS quarantines it. Do ONE of these:

     a) Right-click "PDF Text Editor" in Applications, choose Open, then
        click Open in the dialog. If macOS refuses, go to
        System Settings → Privacy & Security, scroll down, and click
        "Open Anyway", then launch it again.

     b) Or open Terminal and run:
        xattr -dr com.apple.quarantine "/Applications/PDF Text Editor.app"

Using it
  • The app runs in the menu bar as "PDF" — it has no Dock icon.
  • Your browser opens automatically at http://127.0.0.1:5001
  • To reopen the tab, click "PDF" in the menu bar → "Open PDF Editor".
  • To stop it, click "PDF" in the menu bar → "Quit PDF Editor".

Notes
  • Everything runs locally on your Mac. Nothing is uploaded anywhere.
  • Uploaded PDFs and session files are stored in:
      ~/Library/Application Support/PDF Text Editor
  • If it fails to start, the error is written to:
      ~/Library/Logs/PDF Text Editor.log
