import type { MetadataRoute } from "next";

// Lets two pans install to a home screen, dock or start menu and open in its
// own window. Served at /manifest.webmanifest; Next links it from every page.
// The name is always lowercase. Icons and launch screens are drawn by
// scripts/make-app-icons.mjs.
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "two pans",
    short_name: "two pans",
    description: "Tax-ready bookkeeping for small service businesses",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#f3f6f9",
    theme_color: "#f3f6f9",
    categories: ["finance", "business", "productivity"],
    icons: [
      { src: "/app/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/app/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/app/maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/app/monochrome-512.png", sizes: "512x512", type: "image/png", purpose: "monochrome" },
    ],
    // Long-press the app icon (or right-click it on a computer). /go/ picks the business.
    shortcuts: [
      { name: "Record a payment", short_name: "Payment", url: "/go/payment" },
      { name: "Add an expense", short_name: "Expense", url: "/go/expense" },
      { name: "Inbox", short_name: "Inbox", url: "/go/inbox" },
    ],
  };
}
