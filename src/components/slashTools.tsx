import { useCallback, useRef, useState } from "react";
import { AGENTS } from "../lib/agents";
import { api, type AgentId, type Project, type ProjectServer, type ServerList, type SkillAt, type SkillList } from "../lib/api";
import { useT } from "../lib/i18n";
import { toolError } from "../lib/toolError";
import type { Slash, SlashOption } from "../pages/Chat";
import { toast } from "./controls";
import { AddServer, type McpChoice } from "./Servers";
import { NewSkill } from "./Skills";

const GLOBAL = ["wsl", "windows"];

/** /mcp and /skills: what the agent has first, then everything else, added on the spot.
 *  `later`: the copy of the project this conversation will work in does not exist yet. `hide`: a server it never has. */
export function useSlashTools({ agent, project, convo, later, hide, mcp, onMcp, onSkill }: {
  agent: AgentId; project: number | null; convo?: number; later?: boolean; hide?: string; mcp: McpChoice; onMcp: (v: McpChoice) => unknown; onSkill?: () => unknown;
}): { tools: Slash[]; modal: React.ReactNode } {
  const t = useT();
  const [servers, setServers] = useState<{ all: ServerList; mine: ProjectServer[]; project: number | null } | null>(null);
  const [skills, setSkills] = useState<{ list: SkillList; projects: Project[]; project: number | null } | null>(null);
  const [modal, setModal] = useState<"mcp" | "skill" | null>(null);
  const working = useRef(false);
  const wanted = useRef(project);
  wanted.current = project;
  const fail = (e: unknown) => toast(toolError(String(e), t), true);

  const loadServers = useCallback(async () => {
    const [all, mine] = await Promise.all([api.listServers(), api.projectServers(project)]);
    if (wanted.current === project) setServers({ all, mine, project });
  }, [project]);
  const loadSkills = useCallback(async () => {
    const [list, projects] = await Promise.all([api.listSkills(convo), api.listProjects()]);
    if (wanted.current === project) setSkills({ list, projects, project });
  }, [project, convo]);
  /** One change at a time, then read again: even a failure may have changed something. */
  const act = async (f: () => Promise<unknown>, load: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    try { await f(); } catch (e) { fail(e); }
    await load().catch(fail);
    working.current = false;
  };

  const mcpOptions = (): SlashOption[] => {
    if (servers?.project !== project) return [];
    const { all, mine } = servers;
    const a = AGENTS[agent].name;
    const fixed = agent === "antigravity"; // no way to choose per conversation
    const usable = mine.filter((s) => s.name !== hide && s.active.includes(agent));
    const isOn = (s: ProjectServer) => fixed || (mcp[s.name] ?? s.on);
    const own = (s: ProjectServer): SlashOption => ({
      key: `own|${s.name}`, name: s.name, on: isOn(s), stay: true, group: t(isOn(s) ? "sMcpOn" : "sMcpOff"),
      description: [all.servers.find((x) => x.name === s.name)?.target, !isOn(s) && t("sOffHere")].filter(Boolean).join(" · "),
      run: () => {
        if (fixed) return toast(t("mcpFixed", { a }));
        const { [s.name]: _, ...rest } = mcp;
        onMcp(isOn(s) === s.on ? { ...rest, [s.name]: !s.on } : rest);
      },
    });
    const target = { side: "wsl", agent }; // where the agents Hubkeep starts run
    const others = all.servers.filter((s) => s.name !== hide && !usable.some((u) => u.name === s.name)).map((s): SlashOption => ({
      key: s.id, name: s.name, on: false, stay: true, group: t("sMcpOff"), description: `${s.target} · ${t("sForAll", { a })}`,
      run: () => act(async () => {
        const [failed] = await api.switchServer(s.id, [target], true);
        if (failed) throw failed.error;
        await onMcp({ ...mcp, [s.name]: true }); // also restarts the agent, which reads its servers when it starts
        toast(t("mcpNowOn", { x: s.name }), false, { label: t("undo"), run: () => act(async () => { await api.switchServer(s.id, [target], false); await onMcp(mcp); }, loadServers) });
      }, loadServers),
    }));
    return [
      ...usable.filter(isOn).map(own), ...usable.filter((s) => !isOn(s)).map(own), ...others,
      { key: "+", name: `${t("mcpAdd")}…`, on: false, group: t("sMcpOff"), description: t("sMcpNew"), run: () => setModal("mcp") },
    ];
  };

  const skillOptions = (): SlashOption[] => {
    if (skills?.project !== project) return [];
    const { list, projects } = skills;
    const here = list.here ?? (project === null ? null : String(project)); // null: no project, so everywhere
    const reach = [...(here ? [here] : []), "wsl"];
    const linked = list.skills.filter((s) => s.places.some((p) => reach.includes(p.at.owner) && p.agents.includes(agent)));
    const use = (name: string) => ({ claude: `/${name} `, codex: `$${name} `, antigravity: t("sUse", { x: name }) })[agent];
    const idOf = (a: SkillAt) => `${a.owner}|${a.dir}|${a.name}`;
    const where = (owner: string) => (GLOBAL.includes(owner) ? t("skEverywhere") : projects.find((p) => String(p.id) === owner)?.name);
    return [
      ...linked.map((s): SlashOption => ({ key: idOf(s.places[0].at), name: s.name, description: s.description, on: true, group: t("sSkillsOn"), write: use(s.name) })),
      ...list.skills.filter((s) => !linked.some((l) => l.name === s.name)).map((s): SlashOption => {
        const from = s.places[0].at;
        return {
          key: idOf(from), name: s.name, on: false, stay: true, group: t("sSkillsOff"), description: [where(from.owner), s.description].filter(Boolean).join(" · "),
          run: () => later ? toast(t("sLater")) : act(async () => {
            const to = (here ? [here] : list.sides).flatMap((owner) => list.dirs.map((dir) => ({ owner, dir, name: s.name }))).filter((a) => !s.places.some((p) => p.at.owner === a.owner && p.at.dir === a.dir));
            await api.copySkill(from, to, false);
            await onSkill?.();
            toast(t("toolAdded", { x: s.name, p: where(here ?? "wsl") ?? t("sThisCopy") }), false, { label: t("undo"), run: () => act(() => api.deleteSkill(to), loadSkills) });
          }, loadSkills),
        };
      }),
      ...(later || list.here ? [] : [{ key: "+", name: `${t("skNew")}…`, on: false, group: t("sSkillsOff"), description: t("sSkillNew"), run: () => setModal("skill") }]),
    ];
  };

  return {
    tools: [
      { name: "mcp", description: t("sMcp"), options: mcpOptions(), loading: servers?.project !== project, open: () => loadServers().catch(fail) },
      { name: "skills", description: t("sSkills"), options: skillOptions(), loading: skills?.project !== project, open: () => loadSkills().catch(fail) },
    ],
    modal: modal === "mcp" && servers ? (
      <AddServer agents={[...new Set(servers.all.sides.flatMap((s) => s.agents))]} onClose={() => setModal(null)}
        onDone={(name) => { setModal(null); toast(t("mcpAdded")); act(async () => onMcp({ ...mcp, [name]: true }), loadServers); }} />
    ) : modal === "skill" && skills ? (
      <NewSkill list={skills.list} projects={skills.projects} start={project === null ? "global" : String(project)} onClose={() => setModal(null)} onDone={() => { setModal(null); act(async () => onSkill?.(), loadSkills); }} />
    ) : null,
  };
}
