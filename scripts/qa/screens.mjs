// Screen sizes every walk uses, from Playwright's device list (1.64). A phone width is always
// checked at the height a real phone shows the page: the screen minus Safari's or Chrome's bars.
//
// Exists because every walk checked phone widths at 844 or 900px tall, which no phone shows. On
// one build a homepage slide fitted at 390x900, but on a real iPhone (402x681 of page) its tiles,
// dots and button ran past the bottom of the slide and the button was cut off under it. Every
// walk passed; the client's account manager found it on their own phone.

// The phone each single-phone walk uses: iPhone 15 and 16 (393x852 screen, 659 of it is the page).
export const PHONE = { name: "iPhone 15", width: 393, height: 659 };

// Real phones, smallest page area first. Heights are the page area, not the screen.
export const PHONES = [
  { name: "iPhone SE (1st gen)", width: 320, height: 454 }, // 320x568 screen
  { name: "Android small", width: 360, height: 660 }, // 360x800 screen
  { name: "iPhone SE", width: 375, height: 553 }, // 375x667 screen
  { name: "iPhone 12 mini", width: 375, height: 629 }, // 375x812 screen
  { name: "iPhone 14", width: 390, height: 664 }, // 390x844 screen
  { name: "iPhone 15", width: 393, height: 659 }, // 393x852 screen
  { name: "iPhone 16 Pro", width: 402, height: 681 }, // 402x874 screen
  { name: "Pixel 7", width: 412, height: 839 }, // 412x915 screen
  { name: "iPhone 11", width: 414, height: 715 }, // 414x896 screen
  { name: "iPhone 15 Plus", width: 430, height: 739 }, // 430x932 screen
  { name: "iPhone 16 Pro Max", width: 440, height: 763 }, // 440x956 screen
];

// Tablets upright, page area in Safari.
export const TABLETS = [
  { name: "iPad mini", width: 768, height: 954 }, // 768x1024 screen
  { name: "iPad (gen 7)", width: 810, height: 1080 },
  { name: "iPad Air", width: 820, height: 1106 }, // 820x1180 screen
  { name: "iPad Pro 12.9", width: 1024, height: 1292 }, // 1024x1366 screen
];

// The height to check a width at: the real device at that width when there is one, else the
// nearest smaller phone's for phone widths, else 900 for a laptop or desktop window.
export function heightFor(width) {
  const exact = [...PHONES, ...TABLETS].find((s) => s.width === width);
  if (exact) return exact.height;
  if (width <= 480) return [...PHONES].reverse().find((s) => s.width <= width)?.height ?? PHONES[0].height;
  return 900;
}
