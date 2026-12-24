# Zabra brand

**Private. Programmable. Post-Quantum.**
Built for the next century of markets and ownership.

The live guidelines, with downloads, are at [`web/brand.html`](../web/brand.html). Tokens are in [`web/brand.css`](../web/brand.css).

## The idea

Stripes hide, and stripes reveal. A zebra's stripes keep one animal private inside the herd, and no two sets are alike. Zabra works the same way: confidential on demand, provable when you choose. The mark, the artwork, and the product UI all come from that stripe.

## Mark

A solid block cut by two tapering stripes. What is left between them reads as a Z.

| File | Use |
| :--- | :--- |
| [`zabra-wordmark.svg`](../web/assets/zabra-wordmark.svg) | Logo on white or Pale |
| [`zabra-wordmark-white.svg`](../web/assets/zabra-wordmark-white.svg) | Logo on Zabra Green, Deep, or Ink |
| [`zabra-mark.svg`](../web/assets/zabra-mark.svg) | Mark alone, inherits `currentColor` |
| [`zabra-app-icon.svg`](../web/assets/zabra-app-icon.svg) | App icon and avatars |
| [`favicon.svg`](../web/assets/favicon.svg) | Browser tab |
| [`og-card.png`](../web/assets/og-card.png) | Social card, 1200 × 630 |
| [`x-profile.png`](../web/assets/x-profile.png) | X profile picture, 400 × 400 (source: `x-profile.svg`) |
| [`x-banner.png`](../web/assets/x-banner.png) | X banner, 1500 × 500 (source: `x-banner.svg`) |

- Clear space: half the height of the mark on every side.
- Smallest size: 16 px for the mark, 80 px wide for the logo.
- Green, ink, or white only. The wordmark is always lowercase, never letterspaced.

## Stripe

1. **Picture.** Stripes draw every illustration (`art-*.svg`, `zabra-stripes.svg`).
2. **Sealed.** In products, the `.sealed` texture covers what the viewer has no key for. Solid means open. Never use it as decoration.
3. **Hidden mark.** Inside the outline of the Z, stripes invert, so the logo appears without being drawn. Once per surface, and large.

## Color

Green runs flat and edge to edge. No glows, gradients, or glass.

| Name | Token | Hex | Role |
| :--- | :--- | :--- | :--- |
| Zabra Green | `--zabra-green` | `#00863D` | The brand. White or ink type on top |
| Deep | `--zabra-deep` | `#00431F` | Second field, hover states |
| Leaf | `--zabra-leaf` | `#8CCB9B` | Mid tint for fields and artwork |
| Pale | `--zabra-pale` | `#D6EBDB` | Light field, table striping |
| Mist | `--zabra-mist` | `#EDF6EF` | App background |
| Ink | `--zabra-ink` | `#07190F` | Type, footer |
| White | `--zabra-white` | `#FFFFFF` | Page background, type on green |
| Alert | `--zabra-alert` | `#B3261E` | Errors only |

## Type

- **Headlines:** Archivo, 114% width, weight 600, tracking -0.03em to -0.04em.
- **Text and UI:** Archivo, normal width, weights 400 and 600.
- **Hashes, addresses, code:** JetBrains Mono.

## Voice

Visionary on the surface, rigorous underneath. Speak with calm conviction grounded in real capabilities, and show the capability working before describing it.

- Never claim "unbreakable forever." Say NIST post-quantum standards from Block 0, with crypto-agile upgrades.
- Keep protobuf names, byte budgets, and dense tables in the documentation.
- No speculative return language.
