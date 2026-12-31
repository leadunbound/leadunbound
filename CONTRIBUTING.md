# Contributing to LeadUnbound

LeadUnbound is an experimental alpha. Open an issue before writing code: new features are accepted only where the [roadmap](ROADMAP.md) calls for them. [Code of conduct](CODE_OF_CONDUCT.md).

Licence: [AGPL-3.0-only](LICENSE). Contributions are accepted under the same licence. No copyright assignment is required.

## Developer Certificate of Origin
Every commit from an external contributor must carry a `Signed-off-by:` line (`git commit -s`), which certifies the text below. CI checks this on pull requests.

## Developer Certificate of Origin text
```
Developer Certificate of Origin
Version 1.1

Copyright (C) 2004, 2006 The Linux Foundation and its contributors.

Everyone is permitted to copy and distribute verbatim copies of this
license document, but changing it is not allowed.


Developer's Certificate of Origin 1.1

By making a contribution to this project, I certify that:

(a) The contribution was created in whole or in part by me and I
    have the right to submit it under the open source license
    indicated in the file; or

(b) The contribution is based upon previous work that, to the best
    of my knowledge, is covered under an appropriate open source
    license and I have the right under that license to submit that
    work with modifications, whether created in whole or in part
    by me, under the same open source license (unless I am
    permitted to submit under a different license), as indicated
    in the file; or

(c) The contribution was provided directly to me by some other
    person who certified (a), (b) or (c) and I have not modified
    it.

(d) I understand and agree that this project and the contribution
    are public and that a record of the contribution (including all
    personal information I submit with it, including my sign-off) is
    maintained indefinitely and may be redistributed consistent with
    this project or the open source license(s) involved.
```

## Branches and continuous integration
| Branch | Holds |
|---|---|
| `dev` | Integration. Branch from it and open your pull request against it, not against `main` |
| `main` (default) | Reviewed snapshots, updated only by pull request from `dev` |

Do not rewrite pushed history. CI runs amd64 on pushes to `dev` and on pull requests; arm64 runs when the workflow is started by hand.

## Before opening a change
- Read [development and testing](docs/TESTING.md) and run its checks.
- Write the failing test first when behaviour changes. Do not weaken or disable tests.
- Use synthetic data only; never commit secrets, real contacts or logs that hold them.
- Do not add dependencies without a stated reason.
- Update the documentation and [CHANGELOG](CHANGELOG.md).
