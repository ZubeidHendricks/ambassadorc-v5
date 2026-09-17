export interface PipelineSummary {
  generatedAt: string
  scope: 'native operational sales'
  stages: {
    captured: number
    qaPending: number
    qaApproved: number
    readyForExport: number
    filesGenerated: number
    awaitingFeedback: number
    providerSuccess: number
    providerFailure: number
    masterRecords: number
  }
  providers: Array<{ provider: 'NETCASH' | 'QLINK'; label: string; total: number; pending: number; success: number; failure: number }>
  notices: string[]
}

export async function getPipelineSummary(): Promise<PipelineSummary> {
  const token = localStorage.getItem('ambassador_token')
  const response = await fetch('/api/export-feedback/pipeline', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  const payload = await response.json()
  if (!response.ok || !payload.success || !payload.data) {
    throw new Error(payload.error || 'Could not load the operational pipeline.')
  }
  return payload.data as PipelineSummary
}