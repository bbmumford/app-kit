/**
 * @bbmumford/bot-cards - CardModel -> Adaptive Card 1.5 JSON: plan, approval, notice, alert, sign-in and error cards.
 */
import type { CardModel, CardTheme } from '@bbmumford/bot-contracts';

export interface RenderOptions { universalActions: boolean; theme: CardTheme; locale?: string; timezone?: string }

export interface CardRenderer {
  /** Action.Execute when universalActions, else Action.Submit with the same { verb, data }; ids only in data; refresh.userIds <= 60. */
  render(c: CardModel, o: RenderOptions): Record<string, unknown>;
  /** Throws (KitError invalid_input) above maxBytes - Teams rejects cards over about 28 KB; checked at runtime, not only in tests. */
  assertSize(card: Record<string, unknown>, maxBytes?: number): void;
}

export function createCardRenderer(): CardRenderer {
  throw new Error('createCardRenderer is not implemented yet');
}
