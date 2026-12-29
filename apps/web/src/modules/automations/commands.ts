import { CopyPlus, Pencil, Power, Trash2 } from "lucide-react";
import { type Command, type CommandContext, onlyType, targetsOf } from "@/commands/registry.ts";
import { iCan } from "@/data/access.ts";
import { store } from "@/data/store.ts";
import { askToDelete, duplicate, rename, setEnabled } from "./actions.ts";

const isRule = onlyType("automation");
const mine = (context: CommandContext) => isRule(context) && iCan("automations.manage");
const one = (context: CommandContext) => mine(context) && context.targets.length === 1;
const ids = (context: CommandContext) => targetsOf(context, "automation");
const anyOff = (context: CommandContext) => ids(context).some((id) => store.get("automations", id)?.enabled === false);

/** What can be done with a rule, from the list, its page, the command bar and the context menu. */
export const RULE_COMMANDS: Command[] = [
  {
    id: "automation.toggle",
    title: (context) => (anyOff(context) ? "Turn on" : "Turn off"),
    group: "Workspace",
    icon: Power,
    shortcut: "t",
    menu: true,
    keywords: "rule automation enable disable pause switch",
    when: mine,
    run: (context) => setEnabled(ids(context), anyOff(context)),
  },
  {
    id: "automation.rename",
    title: "Rename rule",
    group: "Workspace",
    icon: Pencil,
    shortcut: "e",
    menu: true,
    keywords: "automation name",
    when: one,
    input: {
      placeholder: "Name of the rule",
      initial: (context) => store.get("automations", ids(context)[0])?.name ?? "",
      submit: (text, context) => {
        const id = ids(context)[0];
        if (id && text.trim()) rename(id, text.trim().slice(0, 120));
      },
    },
  },
  {
    id: "automation.duplicate",
    title: "Duplicate rule",
    group: "Workspace",
    icon: CopyPlus,
    menu: true,
    keywords: "automation copy",
    when: one,
    run: (context) => duplicate(ids(context)[0] as string),
  },
  {
    id: "automation.delete",
    title: "Delete rule",
    group: "Workspace",
    icon: Trash2,
    menu: true,
    danger: true,
    keywords: "automation remove",
    when: one,
    run: (context) => askToDelete(ids(context)[0] as string),
  },
];
