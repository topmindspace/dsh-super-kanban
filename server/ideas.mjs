import { randomUUID } from "node:crypto";
import { badRequest, conflict, notFound } from "./http.mjs";
import { t } from "./i18n.mjs";
import { IDEA_LIMIT, IDEA_TEXT_LIMIT } from "./store.mjs";

// The service supplies its active transaction so promotion and task creation commit together.
export function createIdeaCommands({ getState, createTask, checkRevision, touchTask }) {
  function ideaText(value) {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) throw badRequest(t("灵感内容不能为空"));
    if (text.length > IDEA_TEXT_LIMIT) throw badRequest(t("灵感内容最多 {0} 字", [IDEA_TEXT_LIMIT]));
    return text;
  }

  function requireIdea({ id, expectedUpdatedAt }) {
    const idea = getState().ideas.find((item) => item.id === id);
    if (!idea) throw notFound(t("找不到该灵感便签"));
    checkRevision(idea, expectedUpdatedAt, t("灵感便签"));
    return idea;
  }

  return {
    "idea.add"({ text }) {
      if (getState().ideas.length >= IDEA_LIMIT) throw badRequest(t("灵感便签已达 {0} 条，请先清理一些便签", [IDEA_LIMIT]));
      const now = new Date().toISOString();
      const idea = { id: randomUUID(), text: ideaText(text), pinned: false, done: false, createdAt: now, updatedAt: now };
      getState().ideas.unshift(idea);
      return idea;
    },

    "idea.update"(payload) {
      const idea = requireIdea(payload);
      if (Object.hasOwn(payload, "text")) idea.text = ideaText(payload.text);
      for (const field of ["pinned", "done"]) {
        if (!Object.hasOwn(payload, field)) continue;
        if (typeof payload[field] !== "boolean") throw badRequest(t("灵感便签状态无效"));
        idea[field] = payload[field];
      }
      touchTask(idea);
      return idea;
    },

    "idea.delete"(payload) {
      const idea = requireIdea(payload);
      getState().ideas = getState().ideas.filter((item) => item !== idea);
      return { removed: true };
    },

    "idea.clearDone"({ items }) {
      const state = getState();
      const before = state.ideas.length;
      if (items === undefined) {
        // Clients before scoped confirmation intentionally cleared all completed ideas.
        state.ideas = state.ideas.filter((idea) => !idea.done);
      } else {
        if (!Array.isArray(items) || items.length > IDEA_LIMIT ||
            items.some((item) => !item || typeof item.id !== "string" || typeof item.expectedUpdatedAt !== "string")) {
          throw badRequest(t("灵感便签状态无效"));
        }
        const revisions = new Map(items.map(({ id, expectedUpdatedAt }) => [id, expectedUpdatedAt]));
        if (revisions.size !== items.length) throw badRequest(t("灵感便签状态无效"));
        for (const idea of state.ideas) {
          if (revisions.has(idea.id)) checkRevision(idea, revisions.get(idea.id), t("灵感便签"));
        }
        state.ideas = state.ideas.filter((idea) => !idea.done || !revisions.has(idea.id));
      }
      return { removed: before - state.ideas.length };
    },

    "idea.promote"(payload) {
      const idea = requireIdea(payload);
      if (idea.done) throw conflict(t("请先将便签标为未完成"));
      const task = createTask({
        ...payload,
        title: payload.title ?? idea.text.split(/\r?\n/, 1)[0],
        notes: payload.notes ?? idea.text,
      });
      idea.done = true;
      touchTask(idea);
      return task;
    },
  };
}
