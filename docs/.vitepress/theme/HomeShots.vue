<script setup lang="ts">
// The app's own screenshots, shared with the README. Every name and number in them
// is made-up sample data. Light and dark follow the site's switch (the `dark` class
// on <html>), so both are here and CSS shows one; lazy loading skips the hidden ones.
import desktopLight from "../../images/desktop-today-light.webp";
import desktopDark from "../../images/desktop-today-dark.webp";
import phoneLight from "../../images/phone-today-light.webp";
import phoneDark from "../../images/phone-today-dark.webp";
</script>

<template>
  <div class="shots">
    <div class="shot desktop">
      <img class="on-light" :src="desktopLight" width="1366" height="905" loading="lazy" fetchpriority="high"
        alt="Today on a computer in light mode: what came in today and the day's payments">
      <img class="on-dark" :src="desktopDark" width="1366" height="905" loading="lazy" fetchpriority="high"
        alt="Today on a computer in dark mode: what came in today and the day's payments">
    </div>
    <div class="shot phone">
      <img class="on-light" :src="phoneLight" width="390" height="844" loading="lazy" fetchpriority="high"
        alt="Today on a phone: what came in today and a swipeable Inbox question">
      <img class="on-dark" :src="phoneDark" width="390" height="844" loading="lazy" fetchpriority="high"
        alt="Today on a phone in dark mode: what came in today and a swipeable Inbox question">
    </div>
  </div>
</template>

<style scoped>
/* Framed like the app's cards: rounded, with a barely-there edge drawn over the picture. */
.shot { position: relative; overflow: hidden; border-radius: 20px; background: #f3f6f9; }
.shot::after {
  content: ""; position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
  box-shadow: inset 0 0 0 1px rgb(18 28 38 / 0.06);
}
.dark .shot { background: #0a0f15; }
.dark .shot::after { box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.05); }
.shot img { display: block; width: 100%; max-width: none; height: auto; }
.shot .on-dark, .dark .shot .on-light { display: none; }
.dark .shot .on-dark { display: block; }

/* Phones: the top half, ending inside the Inbox card, between two lines of it. */
.shots { margin-top: 32px; }
.desktop { display: none; }
.phone { max-width: 390px; aspect-ratio: 390 / 430; }

/* From here up, the desktop screen. It ends below Bank, where the app's side menu has a gap
   and a payment row ends, so nothing is cut in half. */
@media (min-width: 640px) {
  .shots { margin-top: 40px; }
  .phone { display: none; }
  .desktop { --w: 1366; display: block; aspect-ratio: var(--w) / 729; }
  .desktop img { width: calc(1366 / var(--w) * 100%); }
}

/* Beside the headline: the top-left corner, larger. --w is how much of the 1366 px shows;
   684 ends between the Client and Paid for columns. */
@media (min-width: 1024px) {
  .shots { margin-top: 0; }
  .desktop { --w: 684; }
}
</style>
