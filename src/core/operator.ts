// Who runs this copy. OPERATOR_EMAILS names the people who may open the
// operator's page: a list of email addresses separated by commas or spaces.
// With none set, nobody can, and the page doesn't exist.

export function operatorEmails(env: Record<string, string | undefined> = process.env): string[] {
  return (env.OPERATOR_EMAILS ?? "").split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter((e) => /^[^@\s]+@[^@\s]+$/.test(e));
}

export function isOperator(email: string | null | undefined, env: Record<string, string | undefined> = process.env): boolean {
  return Boolean(email) && operatorEmails(env).includes(email!.trim().toLowerCase());
}
