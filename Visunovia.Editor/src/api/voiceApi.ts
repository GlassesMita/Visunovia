import { isAxiosError } from 'axios'
import { apiClient } from './index'

export interface VoiceSynthesisInput {
  text: string
  textLang: string
  refAudioPath: string
  promptText: string
  promptLang: string
}

export async function generateProjectVoice(
  request: VoiceSynthesisInput & { projectPath: string; characterId?: string },
): Promise<string> {
  try {
    const response = await apiClient.post<{ success: boolean; data?: { relativePath?: string }; error?: string }>(
      '/project/voices/generate', request, { timeout: 190_000 },
    )
    const path = response.data?.data?.relativePath
    if (!response.data?.success || !path) throw new Error(response.data?.error)
    return path
  } catch (error) {
    if (isAxiosError<{ error?: string }>(error) && error.response?.data?.error) {
      throw new Error(error.response.data.error)
    }
    throw error
  }
}
