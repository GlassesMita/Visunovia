<template>
  <section
    class="vn-stage"
    :class="[themeClass, { 'vn-shake': game.shaking }]"
    data-testid="stage"
    @click.capture="onStageClick"
    @wheel.prevent="onStageWheel"
  >
    <div class="vn-background" data-vn-element="stage-background" :style="backgroundStyle" />

    <!-- 左上角地点牌：由「地点」指令写入，空则整块隐藏 -->
    <div v-if="!game.uiHidden && game.location" class="vn-location" data-vn-element="location">{{ game.location }}</div>

    <!-- V-1：视频层（OP/ED/过场）。可跳过的视频点击即跳过 -->
    <video
      v-if="game.movie.src"
      :key="game.movie.key"
      class="vn-movie"
      data-testid="movie-layer"
      :data-movie-key="game.movie.key"
      :src="game.movie.src"
      :loop="game.movie.loop"
      :controls="false"
      autoplay
      playsinline
      @loadedmetadata="restoreMoviePosition"
      @timeupdate="rememberMoviePosition"
      @ended="finishMovie"
      @error="finishMovie"
      @click="game.movie.skippable && finishMovie($event)"
    />

    <div class="vn-character-layer" data-vn-element="characters">
      <!-- V-2：key 带上 sprite/position，换立绘或换位置时才重放进入动画 -->
      <img
        v-for="{ character, effect } in stageCharacters"
        :key="`${character.slot}|${character.sprite}|${character.position}|${effect?.id || 0}`"
        class="vn-character"
        :class="[
          `vn-pos-${character.position}`,
          !effect && !game.characterMotions[character.slot] && character.transition && character.transition !== 'none'
            ? `vn-char-anim-${character.transition}` : '',
        ]"
        :style="effect ? { animation: `vn-${effect.mode} ${effect.seconds}s ease-out forwards` } : characterStyle(character)"
        @animationend="effect && finishCharacterEffect(character.slot, effect.id)"
        :data-speaking="characterSpeakingState(character)"
        :src="character.sprite ? assetUrl(character.sprite) : ''"
        :alt="gameClient.characterName(character.characterId, character.displayName)"
      >
      <div
        v-for="overlay in game.expressionOverlays" :key="overlay.id"
        class="vn-expression" :class="['vn-pos-' + overlayPosition(overlay.slot), overlay.corner]"
        :style="{ width: `${14 * overlay.scale}vmin`, aspectRatio: String(overlay.ratio), animationDelay: `${overlay.seconds}s` }"
        @animationend.self="finishCharacterEffect(overlay.slot, overlay.id)"
      >
        <img v-for="(layer, i) in overlay.layers" :key="i" :src="assetUrl(layer.image)" :style="layer.style" alt="">
      </div>
    </div>

    <ChoicesOverlay />

    <div v-if="game.inputPrompt" class="vn-input-prompt" data-vn-element="input-prompt">
      <p>{{ game.inputPrompt }}</p>
      <button class="vn-button" @click="gameClient.advance()">{{ playerText('continue') }}</button>
    </div>

    <div v-if="!game.uiHidden" class="vn-dialogue-window" data-vn-element="dialogue" data-testid="dialogue-window">
      <div
        v-if="game.dialogue.speaker"
        class="vn-namebox"
        data-vn-element="speaker"
        :data-role="nameboxRole || undefined"
        :style="nameboxStyle"
      ><span class="vn-namebox-bg" aria-hidden="true" /><span class="vn-namebox-label">{{ game.dialogue.speaker }}</span></div>
      <!-- N-1：对白按富文本渲染（粗体/斜体/注音/隐藏文字），打字机按可见字符推进 -->
      <p
        class="vn-dialogue-text"
        data-vn-element="dialogue-text"
        data-testid="dialogue-text"
        :data-typing="game.dialogue.typing ? 'true' : 'false'"
        v-html="dialogueHtml"
      />
      <nav class="vn-quick-menu" data-vn-element="quick-menu">
        <button
          class="vn-quick-button"
          data-vn-element="quick-rollback"
          data-testid="rollback-button"
          :disabled="!gameClient.canRollback"
          :title="playerText('rollbackHint')"
          @click="gameClient.rollback()"
        >{{ playerText('rollback') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-history" @click="gameClient.openOverlay('history')">{{ playerText('historyShort') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-skip" data-testid="skip-button" :class="{ active: game.skipMode }" :aria-pressed="game.skipMode" @click="gameClient.toggleSkip()">{{ playerText('skip') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-auto" :class="{ active: game.autoMode }" :aria-pressed="game.autoMode" @click="gameClient.toggleAuto()">{{ playerText('auto') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-save" @click="gameClient.openOverlay('save')">{{ playerText('save') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-load" @click="gameClient.openOverlay('load')">{{ playerText('load') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-settings" @click="gameClient.openOverlay('prefs')">{{ playerText('settings') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-hide" @click="gameClient.toggleUiHidden()">{{ playerText('hide') }}</button>
        <button class="vn-quick-button" data-vn-element="quick-game-menu" @click="gameClient.openOverlay('gamemenu')">{{ playerText('menu') }}</button>
      </nav>
    </div>
    <button v-else class="vn-unhide" :title="playerText('showUi')" :aria-label="playerText('showUi')" @click="gameClient.toggleUiHidden()" />
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { game, type CharacterView } from '../state/gameState'
import { playerText } from '../state/localization'
import { gameClient } from '../runtime/gameSession'
import { finishCharacterEffect } from '../runtime/characters'
import { assetUrl } from '../core/assets'
import { renderRichText } from '../utils/richText.mjs'
import ChoicesOverlay from './ChoicesOverlay.vue'

defineProps<{ themeClass?: string }>()

const stageCharacters = computed(() => {
  const actors = [...game.characters]
  for (const effect of Object.values(game.characterEffects)) {
    if (effect.exiting) actors.push(effect.actor)
  }
  return actors.sort((a, b) => Number(a.slot) - Number(b.slot))
    .map(character => ({ character, effect: game.characterEffects[character.slot] }))
})

function overlayPosition(slot: string) {
  return game.characters.find(actor => actor.slot === slot)?.position || 'center'
}

function characterStyle(character: CharacterView) {
  const duration = { '--vn-char-duration': `${character.duration || 300}ms` }
  const motion = game.characterMotions[character.slot]
  if (motion?.characterId !== character.characterId) return duration
  const { x, y, scale, rotation, opacity } = motion.transform
  return {
    ...duration,
    translate: `${x}px ${y}px`,
    scale: String(scale),
    rotate: `${rotation}deg`,
    opacity,
    transition: ['translate', 'rotate', 'scale', 'opacity']
      .map((property) => `${property} ${motion.durationMs}ms ${motion.easing}`)
      .join(', '),
  }
}

function restoreMoviePosition(event: Event) {
  const video = event.currentTarget as HTMLVideoElement
  if (Number(video.dataset.movieKey) === game.movie.key && game.movie.position > 0) {
    video.currentTime = game.movie.position
  }
}

function rememberMoviePosition(event: Event) {
  const video = event.currentTarget as HTMLVideoElement
  gameClient.updateMoviePosition(Number(video.dataset.movieKey), video.currentTime)
}

function finishMovie(event: Event) {
  const video = event.currentTarget as HTMLVideoElement
  gameClient.finishMovie(Number(video.dataset.movieKey))
}

const backgroundStyle = computed(() => {
  if (!game.background || !game.language) return {}
  return { '--vn-scene-background': `url("${assetUrl(game.background)}")` }
})

// 名条底色与职务条按角色取（Manifest.resona 的 color / affiliation），没有配置时用主题默认值
const nameboxStyle = computed(() => {
  const color = gameClient.characterColor(game.dialogue.speaker)
  return color ? { '--vn-stage-name': color } : {}
})

const nameboxRole = computed(() => gameClient.characterRole(game.dialogue.speaker))

// 立绘发言高亮状态：有指定发言人时，发言角色为 active，其余在场角色为 dimmed
function characterSpeakingState(character: CharacterView): 'active' | 'dimmed' | 'neutral' {
  const speaker = String(game.dialogue.speaker || '').trim()
  if (!speaker) return 'neutral'
  const displayName = gameClient.characterName(character.characterId, character.displayName).trim()
  if (speaker === character.characterId || speaker === character.displayName || speaker === displayName) {
    return 'active'
  }
  return 'dimmed'
}

// N-1：打字机用「可见字符数」截断富文本；非打字状态直接整句渲染
const dialogueHtml = computed(() => {
  const limit = game.dialogue.typing ? game.dialogue.typedCount : Number.POSITIVE_INFINITY
  return renderRichText(game.dialogue.text, limit).html
})

function onStageClick(event: MouseEvent) {
  // 点击选择项/按钮时不推进对话
  const target = event.target as HTMLElement
  if (target.closest('button')) return
  if (game.uiHidden) {
    gameClient.toggleUiHidden()
    return
  }
  gameClient.advance()
}

// N-2：滚轮上滚 = 回退一句（与 Ren'Py 一致）。阈值过滤触控板的抖动输入。
function onStageWheel(event: WheelEvent) {
  if (game.overlay || game.choices.length) return
  if (event.deltaY > -24) return
  void gameClient.rollback()
}
</script>
