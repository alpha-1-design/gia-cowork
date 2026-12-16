import { z } from 'zod';
import QRCode from 'qrcode';
import { whatsAppBridgeService } from '../WhatsAppBridgeService';
import { defineTool } from './defineTool';
import type { ToolResult } from './types';

// ── WhatsApp bridge tools (GIA Cowork desktop only) ─────────────────────
//
// These wrap the Rust whatsapp_bridge commands (src-tauri/src/whatsapp_bridge.rs),
// which supervise a Node.js sidecar holding a real WhatsApp connection via
// Baileys. This is the "text me, call me if I don't reply in time" channel:
// send a message immediately, and if it goes unread past a deadline, place a
// real WhatsApp voice call playing a TTS clip of the same message. The call
// is automatically cancelled the moment the text gets read.
//
// Everything is desktop-only: the service returns null / unavailable on
// non-Tauri builds, and these tools surface that gracefully.

const bridgeUnavailable = (): ToolResult => ({
  success: false,
  content: '',
  error: 'WhatsApp bridge is only available in the GIA Cowork desktop app.',
});

const whatsappBridgeStartTool = defineTool({
  id: 'whatsapp_bridge_start',
  name: 'whatsapp_bridge_start',
  description:
    'Start the local WhatsApp bridge. On first run this shows a QR code to pair a real WhatsApp account (Baileys sidecar), enabling true two-way messaging with GIA. Use whatsapp_bridge_status to see pairing progress.',
  input: z.object({}),
  execute: async () => {
    if (!whatsAppBridgeService.available()) return bridgeUnavailable();
    try {
      const res = await whatsAppBridgeService.start();
      if (!res) return { success: false, content: '', error: 'WhatsApp bridge did not respond.' };
      if (res.alreadyRunning) return { success: true, content: 'WhatsApp bridge is already running — check whatsapp_bridge_status for pairing state.' };
      return { success: true, content: 'WhatsApp bridge started. Run whatsapp_bridge_status to see the pairing QR and connection state.' };
    } catch (e) {
      return { success: false, content: '', error: e instanceof Error ? e.message : String(e) };
    }
  },
});

const whatsappBridgeStatusTool = defineTool({
  id: 'whatsapp_bridge_status',
  name: 'whatsapp_bridge_status',
  description: 'Check the WhatsApp bridge state: connected (with the paired number), pairing (QR pending), or stopped.',
  input: z.object({}),
  execute: async () => {
    if (!whatsAppBridgeService.available()) return bridgeUnavailable();
    try {
      const status = await whatsAppBridgeService.status();
      if (!status) return { success: false, content: '', error: 'Bridge is not reachable — start it with whatsapp_bridge_start.' };
      if (status.connected) return { success: true, content: `WhatsApp bridge is **connected** (${status.jid || 'account paired'}).` };
      if (status.pairing && status.qr) {
        const dataUrl = await QRCode.toDataURL(status.qr, { margin: 1, width: 240 });
        return {
          success: true,
          content: `WhatsApp is waiting for a scan. Open WhatsApp on the phone, then Linked devices, then scan this.\n\n![WhatsApp pairing code](${dataUrl})`,
        };
      }
      if (status.pairing) return { success: true, content: 'WhatsApp bridge is **pairing**. The code is not ready yet — check status again in a few seconds.' };
      return { success: true, content: 'WhatsApp bridge is running but **not connected**. Pair an account or stop it with whatsapp_bridge_stop.' };
    } catch (e) {
      return { success: false, content: '', error: e instanceof Error ? e.message : String(e) };
    }
  },
});

const whatsappBridgeStopTool = defineTool({
  id: 'whatsapp_bridge_stop',
  name: 'whatsapp_bridge_stop',
  description: 'Stop the local WhatsApp bridge and disconnect the paired account.',
  input: z.object({}),
  execute: async () => {
    if (!whatsAppBridgeService.available()) return bridgeUnavailable();
    try {
      await whatsAppBridgeService.stop();
      return { success: true, content: 'WhatsApp bridge stopped.' };
    } catch (e) {
      return { success: false, content: '', error: e instanceof Error ? e.message : String(e) };
    }
  },
});

const whatsappNotifyTool = defineTool({
  id: 'whatsapp_notify',
  name: 'whatsapp_notify',
  description:
    'Send a WhatsApp message to a phone number (country code, no "+"). Optionally escalate: if the message stays unread after escalateAfterMs, GIA places a real WhatsApp voice call playing the TTS clip at escalateAudioPath (the call is auto-cancelled once the text is read).',
  input: z.object({
    to: z.string().min(1).describe('Phone number with country code, no "+" (e.g. 233201234567)'),
    text: z.string().min(1).describe('The message to send'),
    escalateAfterMs: z.number().optional().describe('Optional: escalate to a voice call if unread after this many milliseconds'),
    escalateAudioPath: z.string().optional().describe('Optional: path to a pre-synthesized TTS clip of the message'),
  }),
  execute: async ({ to, text, escalateAfterMs, escalateAudioPath }) => {
    if (!whatsAppBridgeService.available()) return bridgeUnavailable();
    try {
      const res = await whatsAppBridgeService.notify({ to, text, escalateAfterMs, escalateAudioPath });
      if (!res) return { success: false, content: '', error: 'WhatsApp notify failed.' };
      return {
        success: true,
        content: res.escalated
          ? `✅ WhatsApp message sent to **${to}** — escalation armed (voice call if unread).`
          : `✅ WhatsApp message sent to **${to}**.`,
      };
    } catch (e) {
      return { success: false, content: '', error: e instanceof Error ? e.message : String(e) };
    }
  },
});

// OpenClaw-style two-way answering: when enabled (default), incoming
// WhatsApp messages are answered automatically through GiaBrain. The
// toggle lives in WhatsAppSession so it persists across app restarts.
import { whatsAppSession } from '../whatsappSession';

export function setWhatsAppAutoRespond(enabled: boolean): void {
  whatsAppSession.setAutoRespond(enabled);
}

export function isWhatsAppAutoRespond(): boolean {
  return whatsAppSession.isAutoRespond();
}

const whatsappAutoRespondTool = defineTool({
  id: 'whatsapp_auto_respond',
  name: 'whatsapp_auto_respond',
  description:
    'Control automatic answering of incoming WhatsApp messages. "on" (default): GIA replies to every message it receives on WhatsApp. "off": incoming messages are only surfaced as notifications, not answered.',
  input: z.object({
    action: z.enum(['on', 'off', 'status']).default('status').describe('"on", "off", or "status"'),
  }),
  execute: async ({ action }) => {
    if (action === 'on') {
      setWhatsAppAutoRespond(true);
      return { success: true, content: 'Auto-respond is **on** — GIA will answer incoming WhatsApp messages.' };
    }
    if (action === 'off') {
      setWhatsAppAutoRespond(false);
      return { success: true, content: 'Auto-respond is **off** — incoming messages will only notify.' };
    }
    return { success: true, content: `Auto-respond is currently ${isWhatsAppAutoRespond() ? '**on**' : '**off**'}.` };
  },
});

export const whatsAppBridgeTools = [
  whatsappBridgeStartTool,
  whatsappBridgeStatusTool,
  whatsappBridgeStopTool,
  whatsappNotifyTool,
  whatsappAutoRespondTool,
];
