import { isRouteErrorResponse, Link, Links, Meta, Outlet, Scripts, ScrollRestoration } from "react-router";

import { CARD } from "~/components/card";

import type { Route } from "./+types/root";

import "./app.css";

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-GB">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        {/* Kept out of search results for now. */}
        <meta name="robots" content="noindex" />
        <Meta />
        <Links />
      </head>
      <body>
        <div className="flex min-h-dvh flex-col">
          <SiteHeader />
          <main className="mx-auto w-full max-w-2xl flex-1 px-4 py-6">{children}</main>
        </div>
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

function SiteHeader() {
  return (
    <header className="border-b border-stone-200 bg-white">
      <nav className="mx-auto flex h-14 max-w-2xl items-center px-4">
        <Link
          to="/"
          className="text-xl font-bold tracking-tight focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-900"
        >
          Questionable Focus
        </Link>
      </nav>
    </header>
  );
}

export default function App() {
  return <Outlet />;
}

const ERROR_HEADINGS: Record<number, string> = {
  400: "Something wasn't right",
  403: "That request was refused",
  404: "Page not found",
  429: "Too many requests",
  500: "Something went wrong",
};

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let heading = "Something went wrong";
  let details = "An unexpected error occurred.";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    heading = ERROR_HEADINGS[error.status] ?? "Something went wrong";
    if (error.status === 404) details = "The page you asked for doesn't exist.";
    else if (typeof error.data === "string") details = error.data;
    else details = error.statusText || details;
  } else if (import.meta.env.DEV && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <>
      <title>{`${heading} · Questionable Focus`}</title>
      <section aria-labelledby="error-heading" className={CARD}>
        <h1 id="error-heading" className="text-2xl font-semibold">
          {heading}
        </h1>
        <p className="mt-2 text-stone-700">{details}</p>
        {stack && (
          <pre className="mt-4 w-full overflow-x-auto p-4">
            <code>{stack}</code>
          </pre>
        )}
      </section>
    </>
  );
}
