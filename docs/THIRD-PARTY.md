# Third-party licences

The project is AGPL-3.0-only ([LICENSE](../LICENSE)). Not legal advice; the items below have not had a legal review.

**In every runtime image:** `/app/THIRD-PARTY-NOTICES.txt` lists each JavaScript package with its licence, source and the licence texts it ships. Node.js keeps its text under `/usr/local`, Debian packages under `/usr/share/doc/*/copyright`, and the common texts (GPL, LGPL, Apache and others) are in `/usr/share/common-licenses`.

| Item | Licence | How the obligation is met |
|---|---|---|
| libvips, prebuilt in `@img/sharp-libvips-*` (used by the web framework for images) | LGPL-3.0-or-later | A separate shared library, unmodified and replaceable; text in `/usr/share/common-licenses/LGPL-3`; source and build recipe: <https://github.com/lovell/sharp-libvips> at the version in the notices |
| `caniuse-lite` (browser data) | CC-BY-4.0 | Attribution and source in the notices |
| `@zone-eu/mailsplit` | MIT OR EUPL-1.1+ | Used under MIT |
| `elkjs` (EPL-2.0) | Incompatible | Not shipped; `check-image.mjs` fails an image that has it |

A few packages ship no licence file; the notices say so beside their declared licence. `node scripts/release-check.mjs` builds versioned images, runs the image check on each (failing on error) and writes the notices and image ids to `release/`. It publishes nothing.
