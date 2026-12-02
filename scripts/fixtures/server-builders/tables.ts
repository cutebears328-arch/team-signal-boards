import { defineTable } from "convex/server";
import { v } from "convex/values";
import {
  httpAction,
  internalAction,
  internalMutation,
} from "../../../convex/_generated/server";

export const write = internalMutation({
  args: {},
  handler: async () => null,
});
export const run = internalAction({
  args: {},
  handler: async () => null,
});
export const serve = httpAction(async () => new Response("ok"));
export const fixture = defineTable({ value: v.string() });
