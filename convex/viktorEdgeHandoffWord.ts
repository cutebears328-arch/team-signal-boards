import type { GenericDatabaseWriter, GenericDataModel } from "convex/server";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

type AnyDatabase = GenericDatabaseWriter<GenericDataModel>;
type AccountRange = {
  eq: (field: string, value: string) => AccountRange;
};
type UserRow = {
  _id: string;
  email?: unknown;
  emailVerificationTime?: unknown;
};

function usersAt(db: AnyDatabase, email: string) {
  return db.query("users").withIndex("email", q => q.eq("email", email));
}

export const handoffAddressHeld = internalQuery({
  args: { email: v.string() },
  handler: async (ctx, { email }) => {
    const db = ctx.db as unknown as AnyDatabase;
    const holder = await usersAt(db, email).first();
    return holder !== null;
  },
});

export const restampProvenHandoffUser = internalMutation({
  args: { userId: v.id("users"), email: v.string() },
  handler: async (ctx, { userId, email }) => {
    const db = ctx.db as unknown as AnyDatabase;
    const user = (await db.get(userId)) as UserRow | null;
    if (
      user === null ||
      user.email !== email ||
      user.emailVerificationTime != null
    ) {
      return false;
    }
    const holders = (await usersAt(db, email).collect()) as UserRow[];
    if (
      holders.some(
        holder => holder._id !== userId && holder.emailVerificationTime != null,
      )
    ) {
      return false;
    }
    await db.patch(userId, { emailVerificationTime: Date.now() });
    return true;
  },
});

export const viktorAccountBound = internalQuery({
  args: { providerAccountId: v.string() },
  handler: async (ctx, { providerAccountId }) => {
    const db = ctx.db as unknown as AnyDatabase;
    const account = await db
      .query("authAccounts")
      .withIndex(
        "providerAndAccountId",
        q =>
          (q as unknown as AccountRange)
            .eq("provider", "viktor")
            .eq("providerAccountId", providerAccountId) as never,
      )
      .first();
    return account !== null;
  },
});
