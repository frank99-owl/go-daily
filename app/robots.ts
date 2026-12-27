import { MetadataRoute } from "next";

import { getSiteUrl } from "@/lib/siteUrl";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // Keep these specific to indexing and training. Meta's link preview
      // and user-triggered fetchers must retain the default access below.
      {
        userAgent: ["Meta-WebIndexer", "Meta-ExternalAgent", "AhrefsBot"],
        disallow: "/",
      },
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/", "/account", "/login"],
      },
    ],
    sitemap: `${getSiteUrl()}/sitemap.xml`,
  };
}
