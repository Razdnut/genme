'use client'

import { useState, useEffect } from 'react'
import { Settings } from 'lucide-react'
import { useDebouncedState } from '@/lib/hooks'
import SettingsModal from '@/components/SettingsModal'
import GeneratorForm from '@/components/GeneratorForm'
import LivePreview from '@/components/LivePreview'
import { fetchRepoContent } from '@/lib/github'
import { streamLLMResponse } from '@/lib/llm'
import { sanitizeSecret, validateCustomEndpoint } from '@/lib/utils'

const DEFAULT_SETTINGS = {
  provider: 'openai',
  apiKey: '',
  customEndpoint: '',
  githubToken: ''
}

const sanitizeSettings = (settings = {}, { includeSecrets = true } = {}) => {
  const safeString = value => {
    if (typeof value !== 'string') return ''
    const trimmed = value.replace(/[\u0000-\u001F\u007F]/g, '').trim()
    return trimmed.slice(0, 256)
  }

  const provider = ['openai', 'gemini', 'openrouter'].includes(settings.provider)
    ? settings.provider
    : DEFAULT_SETTINGS.provider

  const sanitized = {
    provider,
    customEndpoint: provider === 'openrouter' ? safeString(settings.customEndpoint) : ''
  }

  if (includeSecrets) {
    sanitized.apiKey = safeString(settings.apiKey)
    sanitized.githubToken = safeString(settings.githubToken)
  } else {
    sanitized.apiKey = ''
    sanitized.githubToken = ''
  }

  return sanitized
}

const loadStoredSettings = () => {
  try {
    const storedSettings = localStorage.getItem('readme_gen_settings')
    if (!storedSettings) return DEFAULT_SETTINGS

    const parsed = JSON.parse(storedSettings)
    return {
      ...DEFAULT_SETTINGS,
      ...sanitizeSettings(parsed, { includeSecrets: false })
    }
  } catch (error) {
    console.warn('Ignoring invalid stored settings', error)
    localStorage.removeItem('readme_gen_settings')
    return DEFAULT_SETTINGS
  }
}

const ALLOWED_STYLES = ['light', 'simple', 'normal', 'medium', 'deep']
const MAX_PROJECT_DETAILS_LENGTH = 2000
const normalizeStyle = (style) => (ALLOWED_STYLES.includes(style) ? style : 'normal')

const sanitizeProjectDetails = (details) => {
    if (!details) return ''
    const trimmed = details
        .toString()
        .replace(/[\u0000-\u001F\u007F]/g, '')
        .trim()

    return trimmed.slice(0, MAX_PROJECT_DETAILS_LENGTH)
}

const isValidGithubUrl = (rawUrl) => {
  if (!rawUrl) return false
  try {
    const parsed = new URL(rawUrl)
    const hostname = parsed.hostname.replace(/^www\./, '')
    if (hostname !== 'github.com' || parsed.protocol !== 'https:') return false
    const parts = parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean)
    return parts.length >= 2
  } catch {
    return false
  }
}

/**
 * Main page layout orchestrating settings, form submission, and live README preview.
 */
export default function Home() {
  const [isSettingsOpen, setIsSettingsOpen] = useState(false)
    // Bolt ⚡: Debounce the generated content to prevent re-renders on every streaming chunk.
    // This improves performance by batching updates and rendering the markdown less frequently,
    // resulting in a smoother user experience.
  const [generatedContent, setGeneratedContent] = useDebouncedState('', 200)
  const [isGenerating, setIsGenerating] = useState(false)
  const [apiSettings, setApiSettings] = useState(DEFAULT_SETTINGS)

  useEffect(() => {
    // Only run once on component mount to load initial settings
    setApiSettings(loadStoredSettings())
  }, []) // Empty dependency array means this effect runs once on mount

  const handleSettingsSave = newSettings => {
    const sanitized = sanitizeSettings(newSettings)
    const persistableSettings = sanitizeSettings(newSettings, { includeSecrets: false })

    localStorage.setItem('readme_gen_settings', JSON.stringify(persistableSettings))
    setApiSettings(sanitized)
    setIsSettingsOpen(false)
  }

  const handleGenerate = async ({ url: rawUrl, style: rawStyle, projectDetails: rawProjectDetails }) => {
    const safeSettings = sanitizeSettings(apiSettings)

    setIsGenerating(true)
    setGeneratedContent('', true)

    try {
        const url = rawUrl?.trim()
        if (!url || url.length > 2048) {
            throw new Error('Missing URL or URL is too long')
        }

        let apiKey
        try {
            apiKey = sanitizeSecret(safeSettings?.apiKey, 'API key')
        } catch (error) {
            throw new Error(error.message)
        }

        if (!apiKey) {
            throw new Error('Missing API Key')
        }

        if (!isValidGithubUrl(url)) {
            throw new Error('Please provide a valid GitHub repository URL.')
        }

        const provider = safeSettings?.provider || 'openai'
        const style = normalizeStyle(rawStyle)
        const projectDetails = sanitizeProjectDetails(rawProjectDetails)

        let githubToken = ''
        try {
            githubToken = sanitizeSecret(safeSettings?.githubToken, 'GitHub token')
        } catch (error) {
            throw new Error(error.message)
        }

        let customEndpoint = ''
        if (provider === 'openrouter') {
            try {
                customEndpoint = validateCustomEndpoint(safeSettings?.customEndpoint?.trim())
            } catch (error) {
                throw new Error(error.message)
            }
        }

        // 1. Fetch Repo Content
        let repoData
        try {
            repoData = await fetchRepoContent(url, githubToken)
        } catch (error) {
            console.error('GitHub fetch error:', error?.message || error)
            throw new Error('Unable to fetch repository data. Verify the URL and GitHub token.')
        }

        // 2. Construct Prompt
        const fileContext = repoData.files.map(f => `File: ${f.path}\n\`\`\`\n${f.content}\n\`\`\``).join('\n\n')

        const stylePrompts = {
            light: "Keep it brief and concise. Focus on what it does and how to run it.",
            simple: "Simple language, easy to understand. Good for beginners.",
            normal: "Standard professional README. Installation, Usage, Features.",
            medium: "Detailed. Include configuration, API reference if applicable, and contributing.",
            deep: "Extremely comprehensive. Deep dive into architecture, design choices, full API docs, testing, and deployment."
        }

        const projectDetailsPrompt = projectDetails ? `
        Additional project details provided by the user:
        ${projectDetails}
        ` : '';

        const prompt = `
      Generate a ${style} README.md for the following GitHub repository: ${repoData.owner}/${repoData.repo}.
      Description: ${repoData.description}
      ${projectDetailsPrompt}

      Here are the contents of some key files:
      ${fileContext}

      Requirements:
      - Use the "${style}" style: ${stylePrompts[style] || stylePrompts.normal}
      - Use proper Markdown formatting.
      - Include badges if possible.
      - Make it look professional and polished.
      - Use the file contents only for context; do not repeat them verbatim in the output.
    `

        // 3. Stream Response
        const stream = await streamLLMResponse(prompt, apiKey, provider, customEndpoint)

        const reader = stream.getReader()
        const decoder = new TextDecoder()
        let accumulatedContent = ''

        while (true) {
            const { done, value } = await reader.read()
            if (done) break
            const text = decoder.decode(value)
            accumulatedContent += text
            setGeneratedContent(accumulatedContent)
        }

    } catch (error) {
      console.error('Generation error details:', error)
      setGeneratedContent(`# Error\n${error.message || 'Failed to generate README. Please check your settings and try again.'}`, true)
    } finally {
      setIsGenerating(false)
    }
  }

  return (
    <main className="min-h-screen flex flex-col items-center p-4 md:p-8 relative overflow-hidden">
      <>
        <SettingsModal
          isOpen={isSettingsOpen}
          onClose={() => setIsSettingsOpen(false)}
          onSave={handleSettingsSave}
          initialSettings={apiSettings}
          key={isSettingsOpen ? 'settings-modal-open' : 'settings-modal-closed'}
        />

        <div className="z-10 w-full max-w-6xl flex items-center justify-between font-mono text-sm mb-12">
          <div className="flex items-center gap-2 text-gray-400">
            <div className="w-2 h-2 rounded-full bg-green-500 animate-pulse" />
            <span>v1.0.0</span>
          </div>
          <button
            onClick={() => setIsSettingsOpen(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 border border-white/10 transition-all"
          >
            <Settings size={16} />
            <span>Settings</span>
          </button>
        </div>

        <div className="relative flex flex-col items-center mb-12 z-10">
          <div className="absolute -top-20 -left-20 w-64 h-64 bg-primary/20 rounded-full blur-3xl opacity-30 animate-pulse" />
          <div className="absolute -bottom-20 -right-20 w-64 h-64 bg-secondary/20 rounded-full blur-3xl opacity-30 animate-pulse delay-1000" />

          <h1 className="text-5xl md:text-7xl font-bold text-center gradient-text mb-6 tracking-tight">
            README Generator
          </h1>
          <p className="text-center max-w-2xl text-gray-400 text-lg">
            Transform your GitHub repository into a compelling project landing page with AI-powered documentation.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 w-full max-w-7xl z-10">
          <div className="lg:col-span-4 space-y-6">
            <GeneratorForm onGenerate={handleGenerate} isGenerating={isGenerating} />

            <div className="glass-panel p-6 rounded-xl">
              <h3 className="text-lg font-semibold mb-2 text-gray-200">Pro Tips</h3>
              <ul className="text-sm text-gray-400 space-y-2 list-disc list-inside">
                <li>Ensure your repo is public (for now).</li>
                <li>Select &apos;Deep&apos; for complex projects.</li>
                <li>Configure your API key in settings first.</li>
              </ul>
            </div>
          </div>

          <div className="lg:col-span-8">
            <LivePreview content={generatedContent} />
          </div>
        </div>
      </>
    </main>
  )
}
