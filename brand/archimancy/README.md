# Archimancy

Open [the visual guide](index.html) locally. Choose the folder for the background. Use the horizontal color logo in documentation and the stacked version on title slides. Every logo has transparent SVG and PNG variants. PNG suffixes give the width in pixels.

| Artwork | Suggested minimum width | Purpose |
|---|---:|---|
| logo | 240 px | Page headers |
| stacked | 160 px | Narrow layouts |
| wordmark | 112 px | Navigation |
| mascot | 80 px | Griffin carrying the castle |
| web/icon.svg | 16 px | Castle and spark |

Allow a quarter of the griffin's height around the artwork, or half the height of the lowercase a around the wordmark. Preserve the air between the griffin and the castle. Use mono for single-ink applications. Mono SVGs contain a luminance mask. Use external images or assign unique mask IDs when inlining multiple copies.

## Web and GitHub

These paths assume the kit sits at brand/archimancy relative to the page. For GitHub, the picture element can go directly in a README.

```html
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="brand/archimancy/dark/color/archimancy-logo-dark.svg">
  <img src="brand/archimancy/light/color/archimancy-logo-light.svg" width="480" height="160" alt="Archimancy">
</picture>
```

```html
<link rel="icon" href="brand/archimancy/light/web/favicon.ico" sizes="16x16 32x32 48x48">
<link rel="icon" href="brand/archimancy/web/favicon.svg" type="image/svg+xml" sizes="any">
<link rel="apple-touch-icon" href="brand/archimancy/light/web/apple-touch-icon-180.png">
<link rel="stylesheet" href="brand/archimancy/web/tokens.css">
```

The shared SVG favicon and CSS follow system preferences. Use data-theme="dark" or data-theme="light" to override the CSS and select the matching logo yourself. Use empty alt text when the adjacent text already names Archimancy.

## Social

Use social/avatar-1024.png for circular profiles, social/banner-1500x500.png for wide headers and social/share-1200x630.png for link previews. These files have solid backgrounds. The app and touch icons use the griffin portrait.

## Editorial

Write **Archimancy** in prose. The lowercase wordmark is custom artwork sharing letterforms with Biomancy. Use Georgia Bold for display, system sans for text and monospace for code. Gold and teal are illustration colors. Use the link and text tokens for readable copy.

**Build castles, not huts.** Use the tagline on launch materials. Follow it with the plain-language promise, “Describe your distributed application as one typed graph in TypeScript.” Keep the griffin unnamed. Its steady grip conveys responsibility and the lifted wings suggest speed. Keep wizardry in illustrations. Explain errors with the affected resource and a concrete next step.
