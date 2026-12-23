# Security Policy

## Supported Versions

Security fixes are applied to the latest published release series:

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using
[GitHub Private Vulnerability Reporting](https://github.com/adam-narozniak/local-tts-with-highlighting/security/advisories/new)
(also available via the **Security → Advisories → Report a vulnerability**
button in this repository).

Please include as much of the following as you can:

- Extension version, Chrome version and operating system
- Clear reproduction steps or a minimal proof of concept
- Affected site, page command or extension component
- Expected impact and any suggested mitigation

Use synthetic test text rather than private reading content.

## Scope

Security reports are especially welcome for issues affecting:

- Content-script isolation, DOM injection or cross-site scripting (XSS) in
  extension pages (`options.html`, `paste.html`, `audio-frame.html`, etc.)
- Content Security Policy (CSP) or cross-origin isolation bypasses
- Unintended access beyond declared permissions (`activeTab`, `scripting`,
  `content_scripts`, `host_permissions`)
- Model/voice download integrity (`extension/kokoro-assets.mjs` SHA-256 and
  size verification) or unintended network requests
- Leaks of reading text, generated audio or diagnostic data into synced storage
  or external hosts

## Response Expectations

We aim to acknowledge private reports within a few days, investigate the root
cause, and coordinate disclosure once a fix is ready.
