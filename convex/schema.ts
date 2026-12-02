import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const schema = defineSchema({
  ...authTables,
  statuses: defineTable({
    userId: v.id("users"),
    name: v.string(),
    role: v.string(),
    work: v.string(),
    state: v.union(
      v.literal("focus"),
      v.literal("available"),
      v.literal("blocked"),
      v.literal("away"),
    ),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_updated", ["updatedAt"]),
});

export default schema;
