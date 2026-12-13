"use client";

import { PageError } from "@/components/PageError";

// The failed request ran on the server, so retry must fetch a new payload.
export default function ReviewError({ error, retry }: { error: Error; retry: () => void }) {
  return <PageError error={error} reset={retry} />;
}
