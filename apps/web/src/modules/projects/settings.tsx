import type { Project } from "@helix/contracts";
import type { ReactNode } from "react";
import { peopleOptions } from "@/commands/core.tsx";
import { Avatar, Badge, Button, ProjectMark } from "@/components/ui/basics.tsx";
import { ObjectMark } from "@/components/ui/object-link.tsx";
import { Picker } from "@/components/ui/picker.tsx";
import { useCan } from "@/data/access.ts";
import { useDerived, useRelated, useRow } from "@/data/hooks.ts";
import { store } from "@/data/store.ts";
import { Link } from "@/nav/link.tsx";
import { archiveProject, updateProject } from "./actions.ts";
import { Box, HuePicker, Option, Quiet, Section, Setting, useApplications } from "./parts.tsx";

export function SettingsTab({ project }: { project: Project }) {
  const canManage = useCan("projects.manage");
  const canAdd = canManage && project.archivedAt === null;
  const lead = useRow("users", project.leadId);
  const base = `/projects/${project.key}`;
  const repositories = useRelated("repositories", "projectId", project.id);
  const applications = useApplications(project.id);
  /** The highest number so far, to show what the key is part of. */
  const newest = useDerived(
    ["issues"],
    () => store.by("issues", "projectId", project.id).reduce((most, issue) => Math.max(most, issue.number), 0),
    [project.id],
  );
  const save = { quiet: true };
  return (
    <div className="flex w-full max-w-2xl flex-col gap-9 px-5 py-5">
      {!canManage && <Quiet>Only people with the admin role can change these settings.</Quiet>}
      <Section title="General">
        <div className="mt-1 flex flex-col gap-4">
          <Setting
            label="Name"
            value={project.name}
            maxLength={80}
            canEdit={canManage}
            check={(text) => (text ? null : "Give the project a name")}
            onSave={(name) => updateProject(project.id, { name }, save)}
          />
          <Setting
            label="What it is about"
            rows="many"
            value={project.description}
            maxLength={2000}
            canEdit={canManage}
            placeholder="The web shop: catalogue, search, basket and checkout."
            onSave={(description) => updateProject(project.id, { description }, save)}
          />
          <div>
            <Option
              label="Key"
              help={
                newest > 0
                  ? `The key cannot be changed. ${project.key}-1 to ${project.key}-${newest} are written in branches, commits, links and messages, and would lead nowhere.`
                  : "The key cannot be changed, because the name of every issue starts with it."
              }
            >
              <code className="font-mono text-sm">{project.key}</code>
            </Option>
            <Option label="Lead" help="Who answers for the project.">
              {canManage ? (
                <Picker
                  label="Change the lead"
                  align="end"
                  options={() => peopleOptions((leadId) => void updateProject(project.id, { leadId }), project.leadId)}
                >
                  <Avatar user={lead} size={16} />
                  {lead?.name ?? <span className="text-subtle">Nobody yet</span>}
                </Picker>
              ) : (
                <span className="flex items-center gap-1.5 text-sm">
                  <Avatar user={lead} size={16} /> {lead?.name ?? "Nobody yet"}
                </span>
              )}
            </Option>
            {canManage && (
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
                <span className="flex items-center gap-2 text-sm">
                  Colour <ProjectMark project={project} size={20} className="rounded-[5px]" />
                </span>
                <HuePicker value={project.hue} onChange={(hue) => void updateProject(project.id, { hue })} />
              </div>
            )}
          </div>
        </div>
      </Section>
      <Section
        title="Repositories"
        note="commands, protected files, instructions for agents"
        action={
          canAdd && (
            <Button asChild>
              <Link href={`${base}?tab=code&link=1`}>Link a repository</Link>
            </Button>
          )
        }
      >
        {repositories.length === 0 ? (
          <Quiet>No repository is linked, so agents cannot work on this project.</Quiet>
        ) : (
          <Box>
            <ul>
              {repositories.map((repository) => (
                <Place
                  key={repository.id}
                  href={`${base}?tab=code&repository=${repository.id}`}
                  preview={`repository:${repository.id}`}
                  mark={<ObjectMark target={{ type: "repository", id: repository.id }} />}
                  name={repository.name}
                >
                  <span className="truncate font-mono text-2xs text-subtle">{repository.defaultBranch}</span>
                </Place>
              ))}
            </ul>
          </Box>
        )}
      </Section>
      <Section
        title="Applications"
        note="snippet, allowed sites, form, privacy"
        action={
          canAdd && (
            <Button asChild>
              <Link href={`${base}?tab=applications&connect=1`}>Connect an application</Link>
            </Button>
          )
        }
      >
        {applications.length === 0 ? (
          <Quiet>No application is connected, so no feedback or errors arrive by themselves.</Quiet>
        ) : (
          <Box>
            <ul>
              {applications.map((application) => (
                <Place
                  key={application.id}
                  href={`${base}?tab=applications&application=${application.id}`}
                  preview={`application:${application.id}`}
                  mark={<ObjectMark target={{ type: "application", id: application.id }} />}
                  name={application.name}
                >
                  {application.widget.allowedOrigins.length === 0 && <Badge tone="warn">Any site may send</Badge>}
                  <span className="text-xs text-subtle">{application.environment}</span>
                </Place>
              ))}
            </ul>
          </Box>
        )}
      </Section>
      {canManage && (
        <Section title={project.archivedAt ? "Archived" : "Archive"}>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="min-w-0 flex-1 basis-72 text-sm text-muted">
              {project.archivedAt
                ? "Restore the project to add issues, repositories and applications again."
                : "Takes the project out of the sidebar and the lists. No new issue, repository or application can be added. Everything in it stays readable, connected applications keep sending, and you can restore it at any time."}
            </p>
            <Button onClick={() => archiveProject(project.id, project.archivedAt === null)}>
              {project.archivedAt ? "Restore project" : "Archive project"}
            </Button>
          </div>
        </Section>
      )}
    </div>
  );
}

function Place({
  href,
  preview,
  mark,
  name,
  children,
}: {
  href: string;
  preview: string;
  mark: ReactNode;
  name: string;
  children: ReactNode;
}) {
  return (
    <li className="border-b border-line last:border-0">
      <Link href={href} data-obj={preview} className="flex h-9 items-center gap-2.5 px-3 text-sm hover:bg-hover">
        {mark}
        <span className="min-w-0 flex-1 truncate">{name}</span>
        {children}
      </Link>
    </li>
  );
}
