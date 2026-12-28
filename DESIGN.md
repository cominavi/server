---
name: ComiNavi
description:
  Focused action surfaces that carry planning intent from discovery to the
  venue.
---

# Design System: ComiNavi

## Overview

**Creative North Star: "The Focused Action Relay"**

ComiNavi's public web surfaces extend the native iOS focused-action language.
Each important moment has one orientation cue, one clear hierarchy, and one
obvious next action. A green opening section, a bold heading with a white
underline and the app wordmark identify every page.

The system is calm rather than quiet to the point of anonymity. Scale, overlap,
and the green accent provide energy; neutral fields and disciplined secondary
copy keep the experience legible under the same attention constraints as the
app.

**Key Characteristics:**

- Strong left alignment and generous breathing room.
- The same header, type scale and action styles across public pages.
- ComiNavi green used deliberately for action and identity.
- System typography with natural Japanese rhythm.
- A clear primary action rather than clusters of equal-weight links.

## Colors

ComiNavi green (`#A3D21B`) is the sole primary accent. Near-black text sits on
white and cool neutral surfaces; secondary text stays visibly subordinate, and
hairline separators organize dense content without framing every region.

**The One Accent Rule.** Green identifies ComiNavi and actionable state. Do not
introduce a second decorative hue to manufacture variety.

| Token        | Value     | Use                                  |
| ------------ | --------- | ------------------------------------ |
| Accent       | `#A3D21B` | Opening sections and active identity |
| Accent ink   | `#253200` | Text and icons on the accent         |
| Ink          | `#161815` | Headings and primary text            |
| Muted        | `#5A6057` | Supporting copy and metadata         |
| Hairline     | `#DFE4DA` | Open-section dividers                |
| Soft surface | `#F3F6EF` | Secondary sections                   |
| Error        | `#B12832` | Invalid invite code in light mode    |

## Typography

All pages use the local system fonts defined in `src/index.css`. Japanese
headings use Hiragino Sans at weight 800, as in the App Store pictures.
Headings break at natural phrases. Body text wraps normally and uses generous
line height. No page downloads a web font.

**The Spoken Phrase Rule.** Authored display copy may break only at natural
semantic phrases. Dynamic plan names and prose retain native line wrapping.

## Layout

The layout behaves like a sequence of focused app states rather than a printed
document. Wide screens use offset content and deliberate negative space; narrow
screens collapse to one readable column without shrinking the primary action
below a comfortable touch target. Full-viewport moments alternate with denser
capability passages to pace the scroll.

The homepage shows the app and says little. Each passage has one heading, one
line, and screens of the app; a visitor who reads only headings and pictures
must understand the map, search, item lists, and Shared Plans. The first screen
holds the App Store action and the demo video at every width. Feature passages
are full-width fields without cards.

## Elevation & Depth

The system is flat by default. Depth comes from tonal surface changes, scale,
overlap, and ambient icon fields. Shadows are soft and sparse, reserved for a
control that genuinely lifts from its field rather than for generic containers.

**The Ambient Depth Rule.** An oversized symbol may sit behind content at very
low opacity, but it can never reduce text contrast or become a watermark logo.

## Shapes

Primary actions and compact status labels use full capsules. Functional surfaces
use generous continuous corners when they need containment, while content
sections generally stay open and rely on spacing rather than boxes.

## Components

- **Wordmark:** the app-icon logo (コ, the three ミ strokes, and NAVI) as the
  `#brand-cominavi` vector symbol in near-black, followed by `コミナビ` in Japanese
  and `ComiNavi` in the other languages. Use this lockup on every header and
  footer. The favicon is a small-size cut with heavier コ and ミ strokes
  and no NAVI.
- **Homepage fields:** the first screen, the Shared Plans passage, and the last
  action stand on solid accent green with accent ink, as in the App Store
  pictures. The venue map stands on a near-black field in both color schemes.
  The other fields are white and soft surface, or their dark counterparts.
- **Marked word:** one key word of a homepage heading has a thick solid
  underline: accent on neutral fields, white on green. On the map field the word
  itself is accent green.
- **Phone:** a screen of the app at its own aspect in a near-black frame. Every
  circle, cut, item list, and person on a screen is fictional (the iOS Debug
  scenarios with the fictional catalog), and the footer says so. The demo
  catalog is that of a past event: cover the name of the event, or show a part
  of the screen below it without the camera, never a changed name.
- **Demo video:** silent, about 15 seconds, in the front phone of the first
  screen. It starts after the page is loaded, only without
  `prefers-reduced-motion`, and only when its pause button is on the screen. A
  picture of its first frame, coloured tables, stands under it. It stops outside
  the screen. A sticker and the row under the phones name the feature that it
  shows.
- **Primary action:** a dark capsule on green or a green capsule on a neutral
  surface, with a comfortable touch height and a visible focus ring.
- **Invitation context:** inviter avatar and display name first, followed by the
  Comiket and explicit Japan-time expiration.
- **Invitation title:** the dynamic plan name is unquoted; the smaller action
  `に参加` follows it on the same line and wraps as one unit, so the title reads
  as one sentence without enlarging the name.
- **Invitation states:** show the homepage’s Shared Plan screens with an
  explicit example label. On phones they follow the invite details and actions.
  A valid invitation opens in the app. When the server cannot check the link,
  explain that it may still work and keep the app action first. When the link is
  unavailable, lead with the homepage and retain the app fallback for a
  well-formed link. Keep the invitation URL free of fragments and queries.
- **Privacy:** both language sections use marked titles, operator and date rows,
  and the same icon and divider treatment as the homepage checklist. Keep
  `/privacy/#english` as the direct link to the English policy.
- **Sign-in:** the restricted form shares the vector mark from `brand.ts` and
  embeds its own styles to keep the page self-contained under its security policy.
- **Guide:** a page under `/guide/` in one reading column, with the header,
  marked words, readiness steps, and footer of the homepage
  (`src/guide.css`). A guide says only what the app does today, and a badge
  above the title calls the app unofficial.
- **Readiness steps:** the "before you go" passage of the homepage. An accent
  capsule names the Comiket, the event days stand in hairline rows, and each
  step is an open row of icon, title, and one sentence. The invitation page
  uses the same component under its actions. Only a C109 invitation shows
  the C109 dates and catalog size.
- **Language switch:** a globe, the current language's own name, and a
  disclosure list of every language under its own name, at the end of the page
  header. The current language carries a check mark.

## Languages

Japanese is the source. English, Simplified Chinese, Traditional Chinese, and
Korean follow the terms of the iOS app (`ios/docs/glossary.md`). The homepage
has one static page for each language (`/`, `/en/`, `/zh-hans/`, `/zh-hant/`,
`/ko/`). The invitation page has one URL for every language, because the app
accepts `/join/<token>` only without a query; it follows the language switch,
then the browser's languages.

Each language reads in its own system face, with the rounded system face for
Latin letters. Japanese and Chinese display copy breaks only at authored phrase
marks; English and Korean balance their headings. In an invitation title the
small action stands where the language puts it: after the plan name in Japanese
and Korean, before it in English and Chinese.

## Responsive and motion

At narrow widths the phones follow the App Store action and begin inside the
first viewport. Authored Japanese display phrases receive explicit semantic
breaks where native wrapping would clip; dynamic plan names retain natural
wrapping. The invitation's primary app action remains visible in the mobile
first viewport after its trust context.

Ambient symbols may drift slowly when motion is allowed. Content, controls, and
route meaning never depend on animation, and reduced-motion preferences disable
the drift.

## Do's and Don'ts

### Do:

- **Do** make the primary action identifiable within a few seconds.
- **Do** use Lucide symbols consistently with the iOS app.
- **Do** let green own meaningful state and leave most of the surface neutral.
- **Do** preserve visible focus, reduced motion, contrast, and responsive CJK
  typography.

### Don't:

- **Don't** use gradients, decorative glassmorphism, or glow effects.
- **Don't** use cream paper, editorial grids, heavy black outlines, offset print
  shadows, or stacked generic cards.
- **Don't** center every section or turn feature copy into an undifferentiated
  marketing list.
- **Don't** animate content into visibility; motion is ambient and optional.
