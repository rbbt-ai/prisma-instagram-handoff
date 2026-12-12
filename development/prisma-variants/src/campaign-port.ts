import { AppError } from './contract.ts';
import { runRavi, type CommandRunner } from './ravi-port.ts';
import { validateCampaign, type CampaignInput } from './campaign.ts';
export interface CampaignClient { call(input: CampaignInput, execute: boolean): Promise<Record<string, any>> }
export class RaviCampaignClient implements CampaignClient {
  constructor(private run: CommandRunner = runRavi) {}
  async call(input: CampaignInput, execute: boolean) {
    validateCampaign(input);
    const args = ['credentials', 'instagram-prisma-campaign', input.action, ...(input.action === 'resume' ? ['--media-id', input.mediaId!] : []), ...(input.imageUrl ? ['--image-url', input.imageUrl] : []), ...(input.action === 'recover-reply' ? ['--comment-id', input.commentId!, '--receipt-hash', input.receiptSha256!, '--dm-delivered'] : []), ...(execute ? ['--execute'] : []), '--json'];
    const response = await this.run(args);
    let result: any;
    try { result = JSON.parse(response.stdout); } catch { throw new AppError('BROKER_ADAPTER_UNAVAILABLE', 'O runtime precisa da extensão de campanha antes de executar.'); }
    if (response.exitCode === 3 && result.error?.code === 'WRITE_REQUIRES_EXECUTE' && result.error?.plan?.status === 'planned') return result.error.plan;
    if (response.exitCode !== 0 || result.success === false) {
      const codes = ['PERMISSION_DENIED','AUTH_MISSING','AUTH_DISABLED','CAMPAIGN_SCOPES_REQUIRED','AUTH_UNAVAILABLE','CAMPAIGN_LOCKED','RECONCILIATION_REQUIRED','CAMPAIGN_DISABLED','CAMPAIGN_CONFLICT','PROVIDER_REQUEST_FAILED','PROVIDER_UNCERTAIN','ACCOUNT_MISMATCH','MEDIA_NOT_OWNED','CONTAINER_NOT_READY'];
      const code = codes.includes(result.error?.code) ? result.error.code : 'CAMPAIGN_FAILED';
      throw new AppError(code, 'Campanha não concluída. Consulte campaign status; não repita escritas incertas.', false, response.exitCode === 3 ? 3 : 1);
    }
    if (!result || !['planned','executed'].includes(result.status) || result.account !== 'prisma.rbbt' || !result.result || typeof result.result !== 'object') throw new AppError('BROKER_RESPONSE_INVALID', 'Resposta de campanha inválida.');
    return result;
  }
}
