import {createServerFn} from "@tanstack/react-start";
import {z} from "zod";
import {contestSnapshot} from "./contest-local.server";
export const fetchContest=createServerFn({method:"POST"})
  .validator(z.union([z.literal(1),z.literal(3),z.literal(5),z.literal("month"),z.literal("year")]))
  .handler(({data})=>contestSnapshot(data));
