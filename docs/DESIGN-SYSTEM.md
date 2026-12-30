# Design system
Tokens are in `apps/web/src/app/globals.css`.

## Identity
LeadUnbound. Original: cold-neutral slate with a teal accent, a mark and a drawn wordmark ([branding](BRANDING.md)). No third-party brand, illustration, screenshot, coral signature palette or matched layout.

## Colour tokens
| Token | Light | Dark | Use |
|---|---|---|---|
| canvas | #F4F6F8 | #0F151B | Page |
| surface | #FFFFFF | #17202A | Cards, tables, panels |
| text | #17212B | #E6EDF3 | Body |
| text-muted | #52606D | #9FB0BF | Secondary |
| border | #D5DEE6 | #2C3A47 | Decorative dividers |
| control-border | #748494 | #677B8E | Inputs and buttons |
| accent | #0F6E6E | #4FC3BD | Primary action, focus ring |
| on-accent | #FFFFFF | #07201F | Text on accent |
| success | #1E6B3A | #6CCB8B | |
| warning | #8A5300 | #F0B45A | |
| danger | #B3261E | #FF8A80 | |
| info | #1F5FA8 | #8AB8F0 | |

Computed WCAG 2.x contrast: every text and semantic colour is at least 5.5:1 on canvas and surface in both themes; on-accent is 6.0:1 light and 8.0:1 dark; control-border is at least 3.5:1. `border` is decorative and must not be the only sign of a control. Meaning never relies on colour alone.

Derived: `accent-soft` (10% accent on surface) marks the current navigation item, step or notice; cards carry one faint shadow (`--elevation`).

## Type, space, shape
System UI font stack (no external font requests); 12/14/16/20/24/32 px; body 14 in tables, 16 in forms. 4 px spacing grid. Radius 6 px controls, 10 px cards. Motion 150–200 ms, off under reduced-motion.

## Components
| Component | Rules |
|---|---|
| App shell | Left grouped navigation, compact top bar with workspace switch; drawer on narrow screens |
| Data table | Column visibility, sort, filter, selection with bulk bar, cursor pagination, sticky header, keyboard rows |
| Side panel | Evidence with source, URL, observed time; closes with Escape, returns focus |
| Status pill | Icon and word. Run status and send status are separate pills, always visible on agent pages |
| Score bar | Number, bar, "why" link to components and evidence. Unknown shows "Unknown", never 0 |
| Sequence editor | Step cards with day/wait markers and a separate preview inspector |
| Wizard | Five steps, saved per step, back without loss. On a phone the stepper shows markers; the current step's name heads the page |
| Tabs | Sibling screens (lead, agent and settings sections) as links, underlined when current |
| Page header | Breadcrumb, title and one sentence saying what the screen is for |
| Disclosure | Less common choices (advanced AI settings in guided setup, extra signal filters) stay folded until asked for, and open when in use |
| Forms | Visible labels, inline errors, disabled reason stated |
| Dialogs | Name the consequence; typed confirmation for destructive actions |
| Demo marker | "DEMO" on any fixture data |

## Accessibility and responsiveness
Target WCAG 2.2 AA: full keyboard use, visible focus, 24 px minimum targets, landmarks, announced errors and status changes, charts with a table alternative. Desktop first. Narrow screens must support monitoring, review and pause; dense administration may require wider screens.

## Implementation note
CSS custom properties consumed by Tailwind; theme follows the system setting with a manual override stored per browser. Components are hand-written on native HTML elements in apps/web/src/components; no component library is used. Built so far: shell, buttons, form controls, cards, tables that stack on phones, dialogs, status pills, loading/empty/error states.
