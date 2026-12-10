<template>
  <div v-if="game.choices.length" class="vn-choices" data-vn-element="choices" data-testid="choices">
    <p v-if="game.choiceCountdown > 0" class="vn-choice-timer" data-vn-element="choice-timer" data-testid="choice-timer">
      {{ playerText('choiceRemaining', { seconds: game.choiceCountdown }) }}
    </p>
    <button
      v-for="choice in game.choices"
      :key="choice.index"
      class="vn-choice"
      data-vn-element="choice-button"
      data-testid="choice-button"
      :class="{ locked: !choice.available }"
      :disabled="!choice.available"
      :title="choice.available ? '' : playerText('choiceLocked')"
      @click="gameClient.choose(choice.index)"
    >
      {{ choice.text }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { game } from '../state/gameState'
import { playerText } from '../state/localization'
import { gameClient } from '../runtime/gameSession'
</script>
