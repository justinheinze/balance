import { hashToken } from "@/core/yearend/build";
import { pool } from "@/lib/db";
import { streamPackage } from "@/lib/yearend";

// A year-end package shared by link, for a preparer without a two pans
// account. Works until the link expires (7 days) or the owner withdraws it.
// Only the SHA-256 of the token is stored, so the database can't give it out.
export async function GET(_req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return gone();
  const row = (await pool.query("SELECT * FROM app.shared_package($1)", [hashToken(token)])).rows[0];
  if (!row) return gone();
  return streamPackage(row.blob_pathname, `${row.business_name} ${row.year} year-end package.zip`);
}

function gone() {
  return new Response("This link has expired or was withdrawn. Ask for a new one.", {
    status: 404, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}
