import { oo } from "@orpc/openapi";
import { os } from "@orpc/server";

// Documents a conditional GET: the If-None-Match request header, the ETag and
// Cache-Control response headers, and the 304 response. The headers themselves
// are set in `src/api/app.ts`.
//
// oRPC applies operation extenders from middlewares and errors, not from a
// wrapped procedure, so the documentation is a no-op middleware.
export function conditionalGetSpec(okDescription: string) {
  return oo.spec(
    os.middleware(async ({ next }) => next()),
    (operation) => ({
      ...operation,
      parameters: [
        ...(operation.parameters ?? []),
        {
          name: "If-None-Match",
          in: "header",
          required: false,
          description: "An ETag from an earlier response.",
          schema: { type: "string" },
        },
      ],
      responses: {
        ...operation.responses,
        "200": {
          ...(operation.responses?.["200"] as object | undefined),
          description: okDescription,
          headers: {
            ETag: {
              description: "Strong ETag of the response bytes.",
              schema: { type: "string" },
            },
            "Cache-Control": { schema: { type: "string" } },
          },
        },
        "304": {
          description: "The client's copy is current.",
          headers: {
            ETag: { schema: { type: "string" } },
          },
        },
      },
    }),
  );
}
