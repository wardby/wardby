import { loadSlackConfig, loadSlackSignInConfig } from "../../config/providers.js";
import type { PersonalNotifierRegistry } from "../../core/personal-notify/types.js";
import type { ChatProviderRegistry } from "../chat/types.js";
import { SlackPersonalNotifier } from "./slack.js";

/**
 * The personal-notification providers an admin has set up fully: Slack needs both its bot (WARDBY_SLACK_BOT_TOKEN,
 * the chat provider) and its Sign in with Slack client (WARDBY_SLACK_CLIENT_ID/SECRET). Empty otherwise.
 */
export function buildPersonalNotifiers(
  chat: ChatProviderRegistry,
  env: NodeJS.ProcessEnv = process.env,
  fetchImpl?: typeof fetch,
): PersonalNotifierRegistry {
  const slack = loadSlackConfig(env);
  const signIn = loadSlackSignInConfig(env);
  if (!slack || !signIn || !chat.slack) return {};
  return { slack: new SlackPersonalNotifier(chat.slack, slack, signIn, fetchImpl) };
}
