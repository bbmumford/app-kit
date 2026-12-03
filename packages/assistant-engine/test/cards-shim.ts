// The engine's tests draw plan cards with the kit's card package (a test-only dependency).
import type { Plan } from '@bbmumford/bot-contracts';
import { renderAdaptive, typedOf } from '@bbmumford/bot-cards';

export const planCardAdaptive = (plan: Plan) => renderAdaptive({ kind: 'plan', plan }, { universalActions: true, theme: { productName: 'Test' } });
export const typedOfCard = typedOf;
