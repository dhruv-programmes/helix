import type { Document } from "@helix/contracts";
import {
  Archive,
  BookOpen,
  Bug,
  Calendar,
  ClipboardList,
  Cloud,
  Code,
  Compass,
  CreditCard,
  Database,
  FileText,
  Flag,
  FlaskConical,
  Globe,
  GraduationCap,
  Handshake,
  Headset,
  KeyRound,
  Lightbulb,
  ListChecks,
  Map as MapIcon,
  Megaphone,
  Palette,
  Rocket,
  Scale,
  Server,
  Shield,
  ShoppingCart,
  Smartphone,
  Target,
  Terminal,
  Truck,
  Users,
  Wrench,
} from "lucide-react";
import type { CommandOption, Icon } from "@/commands/registry.ts";
import { cn } from "@/lib/utils.ts";
import { updateDocument } from "./documents.ts";

/** The name is what is stored, so changing how one looks changes it everywhere. */
const ICONS: Record<string, { title: string; icon: Icon; keywords?: string }> = {
  book: { title: "Book", icon: BookOpen, keywords: "guide handbook" },
  checklist: { title: "Checklist", icon: ListChecks, keywords: "steps tasks" },
  notes: { title: "Notes", icon: ClipboardList, keywords: "meeting minutes" },
  calendar: { title: "Calendar", icon: Calendar, keywords: "plan date" },
  map: { title: "Map", icon: MapIcon, keywords: "roadmap" },
  compass: { title: "Compass", icon: Compass, keywords: "strategy direction" },
  target: { title: "Target", icon: Target, keywords: "goal" },
  flag: { title: "Flag", icon: Flag, keywords: "milestone decision" },
  rocket: { title: "Rocket", icon: Rocket, keywords: "release launch deploy" },
  idea: { title: "Light bulb", icon: Lightbulb, keywords: "idea proposal" },
  experiment: { title: "Flask", icon: FlaskConical, keywords: "experiment test research" },
  bug: { title: "Bug", icon: Bug, keywords: "triage incident" },
  tools: { title: "Wrench", icon: Wrench, keywords: "maintenance setup fix" },
  code: { title: "Code", icon: Code, keywords: "development api" },
  terminal: { title: "Terminal", icon: Terminal, keywords: "commands runbook" },
  database: { title: "Database", icon: Database, keywords: "data schema" },
  server: { title: "Server", icon: Server, keywords: "infrastructure" },
  cloud: { title: "Cloud", icon: Cloud, keywords: "hosting" },
  shield: { title: "Shield", icon: Shield, keywords: "security privacy" },
  key: { title: "Key", icon: KeyRound, keywords: "access sign in" },
  people: { title: "People", icon: Users, keywords: "team customers" },
  learning: { title: "Graduation cap", icon: GraduationCap, keywords: "onboarding training" },
  support: { title: "Headset", icon: Headset, keywords: "support help" },
  handshake: { title: "Handshake", icon: Handshake, keywords: "partners agreement" },
  megaphone: { title: "Megaphone", icon: Megaphone, keywords: "marketing announcement" },
  design: { title: "Palette", icon: Palette, keywords: "design brand" },
  payments: { title: "Card", icon: CreditCard, keywords: "payment billing refund" },
  shop: { title: "Shopping cart", icon: ShoppingCart, keywords: "store checkout" },
  delivery: { title: "Truck", icon: Truck, keywords: "delivery shipping orders" },
  phone: { title: "Phone", icon: Smartphone, keywords: "mobile app" },
  web: { title: "Globe", icon: Globe, keywords: "website language" },
  legal: { title: "Scales", icon: Scale, keywords: "legal policy terms" },
  archive: { title: "Box", icon: Archive, keywords: "old reference" },
};

/** Another program may have stored a character instead of a name. It is shown as it is. */
export function DocumentIcon({ icon, className }: { icon: string | null; className?: string }) {
  const known = icon ? ICONS[icon] : undefined;
  if (icon && !known && [...icon].length <= 4 && !/^[\w-]+$/.test(icon))
    return (
      <span aria-hidden="true" className={cn("inline-grid size-4 shrink-0 place-items-center leading-none", className)}>
        {icon}
      </span>
    );
  const Mark = known?.icon ?? FileText;
  return <Mark className={cn("size-3.5 shrink-0 text-subtle", className)} />;
}

export const iconOptions = ({ id, icon }: Pick<Document, "id" | "icon">): CommandOption[] => [
  ...(icon ? [{ id: "none", title: "No icon", icon: FileText, run: () => updateDocument(id, { icon: null }) }] : []),
  ...Object.entries(ICONS).map(([name, each]) => ({
    id: name,
    title: each.title,
    icon: each.icon,
    ...(each.keywords ? { keywords: each.keywords } : {}),
    selected: name === icon,
    run: () => updateDocument(id, { icon: name }),
  })),
];
