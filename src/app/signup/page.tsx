import { redirect } from "next/navigation";

// A link to hand out: the same emailed-link form creates new accounts.
export default function SignUp() {
  redirect("/signin?new=1");
}
