import { firebase } from "./store.js";
import { initializeStall } from "./menu.js";
const { getAuth, store } = firebase();
const auth = await getAuth();
const user = await auth.getUser(process.env.ADMIN_UID || "");
if (!user.email || user.disabled)
  throw new Error("Set ADMIN_UID to an active Firebase email account.");
await store.tx(async (t) => {
  if (await t.get("settings/store"))
    throw new Error("Already configured. Use staff management.");
  t.put("users/" + user.uid, {
    id: user.uid,
    email: user.email,
    role: "admin",
    active: true,
  });
  await initializeStall(t);
});
console.log(
  "LIVE PAROTO initialized. Sign in at /admin to configure and open the stall.",
);
