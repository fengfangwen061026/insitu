import { ipcRenderer } from 'electron'
import type {
  CarbonOrder,
  CommercialAccountState,
  CommercialConfigInput,
  CreditLedgerItem,
  CreditPackage,
  ExportAuthorizeResult,
  ExportCompleteInput,
  UserProfileInput
} from '@shared/commercial'
import type {
  ExportAuthorizationStatus,
  ExportDocumentRequest,
  ExportHistoryEntry,
  ExportResult
} from '@shared/export'

/** 账号、托管积分、支付与付费文档导出 preload 通道 */
export const commercialApi = {
  exportDocument: (args: ExportDocumentRequest): Promise<ExportResult> =>
    ipcRenderer.invoke('export:document', args),
  exportHistory: (limit?: number): Promise<ExportHistoryEntry[]> =>
    ipcRenderer.invoke('export:history', limit === undefined ? undefined : { limit }),
  exportStatus: (): Promise<ExportAuthorizationStatus> => ipcRenderer.invoke('export:status'),

  commercialStatus: (): Promise<CommercialAccountState> => ipcRenderer.invoke('commercial:status'),
  commercialSetConfig: (input: CommercialConfigInput): Promise<CommercialAccountState> =>
    ipcRenderer.invoke('commercial:setConfig', input),
  commercialSendCode: (email: string): Promise<void> =>
    ipcRenderer.invoke('commercial:sendCode', { email }),
  commercialLogin: (input: { email: string; code: string }): Promise<CommercialAccountState> =>
    ipcRenderer.invoke('commercial:login', input),
  commercialLogout: (): Promise<void> => ipcRenderer.invoke('commercial:logout'),
  commercialDeleteAccount: (): Promise<void> => ipcRenderer.invoke('commercial:deleteAccount'),
  commercialUpdateProfile: (input: UserProfileInput): Promise<CommercialAccountState> =>
    ipcRenderer.invoke('commercial:updateProfile', input),
  commercialPackages: (): Promise<CreditPackage[]> => ipcRenderer.invoke('commercial:packages'),
  commercialCreateOrder: (input: { skuId: string; idempotencyKey: string }): Promise<CarbonOrder> =>
    ipcRenderer.invoke('commercial:createOrder', input),
  commercialPollOrder: (idempotencyKey: string): Promise<CarbonOrder> =>
    ipcRenderer.invoke('commercial:pollOrder', { idempotencyKey }),
  commercialLedger: (): Promise<CreditLedgerItem[]> => ipcRenderer.invoke('commercial:ledger'),
  commercialAuthorizeExport: (
    input: Pick<ExportDocumentRequest, 'docId' | 'format'>
  ): Promise<ExportAuthorizeResult> => ipcRenderer.invoke('commercial:authorizeExport', input),
  commercialCompleteExport: (input: ExportCompleteInput): Promise<void> =>
    ipcRenderer.invoke('commercial:completeExport', input),
  onCommercialBalanceChanged: (cb: (state: CommercialAccountState) => void): (() => void) => {
    const handler = (_event: unknown, payload: CommercialAccountState): void => cb(payload)
    ipcRenderer.on('commercial:balanceChanged', handler)
    return () => ipcRenderer.off('commercial:balanceChanged', handler)
  }
}
