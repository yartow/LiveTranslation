export default function NotFound() {
  return (
    <div className="min-h-screen w-full flex flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground">
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p className="text-sm text-muted-foreground">There is nothing at this address.</p>
      {/* A real page load, not a router link: the server sends a phone on to the listener page. */}
      <a href="/" className="rounded-md border border-border px-4 py-2 text-sm font-medium">Go to the start page</a>
    </div>
  );
}
