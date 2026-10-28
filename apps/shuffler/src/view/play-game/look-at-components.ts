import { GameState, GameCard, WhatHappened } from "../../GameState.js";
import { CardAction, formatCardContainer } from "../common/shared-components.js";
import { GameId } from "../../domain-types.js";

function formatLookAtCardActionsHtmlFragment(game: GameState, gameCard: GameCard): string {
  const actions: CardAction[] = [
    { action: "Play", endpoint: "/play-card", title: "Copy image and remove from Look At", cssClass: "play-button" },
    { action: "Put in Hand", endpoint: "/put-in-hand", title: "Move card to hand", cssClass: "put-in-hand-button" },
    { action: "Put on Top", endpoint: "/put-on-top", title: "Move card to top of library", cssClass: "put-on-top-button" },
    { action: "Put on Bottom", endpoint: "/put-on-bottom", title: "Move card to bottom of library", cssClass: "put-on-bottom-button" },
  ];

  return `<div class="card-buttons">
    ${formatCardActionsGroupHtmlFragment(actions, game.gameId, gameCard.gameCardIndex, game.getStateVersion(), gameCard.card.cardDefinitionId, gameCard.currentFace)}
  </div>`;
}

export function formatLookAtHtmlFragment(game: GameState, whatHappened: WhatHappened): string {
  const lookAtCards = game.listLookAt();

  if (lookAtCards.length === 0) {
    return `<div id="look-at-section" class="look-at-section" ></div>`;
  }

  const lookAtArea = lookAtCards
    .map((gameCard: any) => {
      const actions = formatLookAtCardActionsHtmlFragment(game, gameCard);
      return formatCardContainer({ gameCard, gameId: game.gameId, expectedVersion: game.getStateVersion(), actions, whatHappened });
    })
    .join("");

  return `<div id="look-at-section" class="look-at-section" >
      <div id="look-at-area" class="look-at-area">
        ${lookAtArea}
      </div>
    </div>`;
}

function formatCardActionButtonHtmlFragment(
  action: string,
  endpoint: string,
  gameId: GameId,
  cardIndex: number,
  expectedVersion: number,
  title: string,
  cssClass = "card-action-button",
  cardId?: string,
  currentFace?: "front" | "back"
): string {
  const cardIdAttr = action === "Play" && cardId ? `data-card-id="${cardId}"` : "";
  const faceAttr = action === "Play" && currentFace ? `data-current-face="${currentFace}"` : "";
  const extraAttrs = [cardIdAttr, faceAttr].filter(Boolean).join(" ");
  const swapAttr = `hx-swap="outerHTML"`;
  const actionId = `look-at-action-${action.toLowerCase().replace(/\s+/g, "-")}-${cardIndex}`;
  return `<button id="${actionId}" class="${cssClass}"
                    hx-post="${endpoint}/${gameId}/${cardIndex}"
                    hx-vals='{"expected-version": ${expectedVersion}}'
                    hx-target="#game-container"
                    ${swapAttr}
                    ${extraAttrs}
                    onclick="event.stopPropagation()"
                    title="${title}">
            ${action}
          </button>`;
}

function formatCardActionsGroupHtmlFragment(actions: CardAction[], gameId: GameId, cardIndex: number, expectedVersion: number, cardId?: string, currentFace?: "front" | "back"): string {
  return actions
    .map((action) => formatCardActionButtonHtmlFragment(action.action, action.endpoint, gameId, cardIndex, expectedVersion, action.title, action.cssClass, cardId, currentFace))
    .join("");
}
