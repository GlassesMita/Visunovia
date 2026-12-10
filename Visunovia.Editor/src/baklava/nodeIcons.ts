import type { Component } from 'vue'
import {
  ArrowUpRight, Box, Braces, Dice5, FolderOpen, GitBranch, ListChecks,
  MessageSquare, Pause, Play, Square, Tag, Users, Wrench, Zap,
} from 'lucide-vue-next'

const nodeIcons: Record<string, Component> = {
  StartNode: Play,
  EndNode: Square,
  EventNode: Zap,
  DialogueNode: MessageSquare,
  CharacterControlNode: Users,
  BranchNode: GitBranch,
  LogicNode: Wrench,
  ChoiceNode: ListChecks,
  LabelNode: Tag,
  JumpNode: ArrowUpRight,
  InputNode: Pause,
  RandomNode: Dice5,
  ResourceNode: FolderOpen,
  CustomEventNode: Braces,
}

export function getNodeIcon(type: string): Component {
  return Object.hasOwn(nodeIcons, type) ? nodeIcons[type] : Box
}
