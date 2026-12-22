# Security

## Report a problem privately

Use **Report a vulnerability** on the
[Security tab](https://github.com/hmrdkn-labs/simetric/security) of this repository. Never
report a security problem in a public issue.

## Which versions get fixes

The latest release and `main`. simetric has one maintainer, so there is no promised response
time.

## What matters most

[README, Security](README.md#security) says how these are meant to work. Report any way around
them.

- **Machine tokens:** reading one from the database, writing samples without a live one, or
  writing as another machine with your own.
- **The page and `/api/*`:** reading them without the password or a valid Cloudflare Access
  sign-in.
- **The sender's token file** (`~/.config/simetric/token`): anything that exposes the token to
  other users of the machine, beyond the BusyBox `wget` case the README already describes.
- **The installer** (`sender/install`), which is often piped from the network into `sh`:
  anything that makes it run or install something else, or leak the token.

## What to send

- What an attacker can do, and what they need to have first.
- The steps to reproduce it, on a copy you run yourself. Do not test someone else's copy.
- The version or commit, and for a sender or installer problem, the machine's OS.

**Never send a real token, password or `simetric.config.json`.** Make up values, and remove
your addresses from any output. If a real token or password has leaked, replace it now:
[revoke the machine](README.md#day-to-day), or set a new password and deploy.
