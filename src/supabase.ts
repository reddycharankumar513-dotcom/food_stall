import { createClient } from "@supabase/supabase-js";

const { auth } = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  { auth: { detectSessionInUrl: false } },
);

export function observe(update: (signedIn: boolean) => void) {
  const { data } = auth.onAuthStateChange((_event, session) => {
    update(!!session?.user);
  });
  return () => data.subscription.unsubscribe();
}

export async function login(email: string, password: string) {
  const { error } = await auth.signInWithPassword({ email, password });
  if (error) throw error;
}
export async function logout() {
  const { error } = await auth.signOut({ scope: "local" });
  if (error) throw error;
}
export async function token() {
  return (await auth.getSession()).data.session?.access_token;
}
