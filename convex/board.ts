import { v } from "convex/values";
import { authenticatedMutation, authenticatedQuery } from "./functions";

const state = v.union(
  v.literal("focus"),
  v.literal("available"),
  v.literal("blocked"),
  v.literal("away"),
);
const row = v.object({
  _id: v.id("statuses"),
  _creationTime: v.number(),
  userId: v.id("users"),
  name: v.string(),
  role: v.string(),
  work: v.string(),
  state,
  updatedAt: v.number(),
});

export const list = authenticatedQuery({
  args: {},
  returns: v.object({ rows: v.array(row), mine: v.union(row, v.null()) }),
  handler: async ctx => {
    const rows = await ctx.db
      .query("statuses")
      .withIndex("by_updated")
      .order("desc")
      .take(500);
    const mine = await ctx.db
      .query("statuses")
      .withIndex("by_user", q => q.eq("userId", ctx.userId))
      .unique();
    return { rows, mine };
  },
});

export const save = authenticatedMutation({
  args: { name: v.string(), role: v.string(), work: v.string(), state },
  returns: v.null(),
  handler: async (ctx, args) => {
    const name = args.name.trim(),
      role = args.role.trim(),
      work = args.work.trim();
    if (!name || name.length > 60)
      throw new Error("Use a name between 1 and 60 characters.");
    if (role.length > 80)
      throw new Error("Keep your role under 80 characters.");
    if (!work || work.length > 280)
      throw new Error("Write an update between 1 and 280 characters.");
    const previous = await ctx.db
      .query("statuses")
      .withIndex("by_user", q => q.eq("userId", ctx.userId))
      .unique();
    const value = {
      name,
      role,
      work,
      state: args.state,
      updatedAt: Date.now(),
    };
    if (previous) await ctx.db.patch(previous._id, value);
    else await ctx.db.insert("statuses", { ...value, userId: ctx.userId });
    return null;
  },
});

export const refresh = authenticatedMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const mine = await ctx.db
      .query("statuses")
      .withIndex("by_user", q => q.eq("userId", ctx.userId))
      .unique();
    if (!mine) throw new Error("Post an update first.");
    await ctx.db.patch(mine._id, { updatedAt: Date.now() });
    return null;
  },
});

export const remove = authenticatedMutation({
  args: {},
  returns: v.null(),
  handler: async ctx => {
    const mine = await ctx.db
      .query("statuses")
      .withIndex("by_user", q => q.eq("userId", ctx.userId))
      .unique();
    if (mine) await ctx.db.delete(mine._id);
    return null;
  },
});
