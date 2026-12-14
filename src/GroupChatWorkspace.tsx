import "./team-lumen-play-chat.css";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, Check, ChevronDown, Mic, Paperclip, Phone, SmilePlus, Plus, Send, Settings, Trash2, UserPlus, UserRound, Users, Video, X } from "lucide-react";
import Peer from "peerjs";
import AudioMessagePlayer from "./AudioMessagePlayer";
import { supabase } from "./auth";
import TeamChatEmojiPicker from "./TeamChatEmojiPicker";

type Connection = { id: string; user_low: string; user_high: string };
type Profile = { id: string; display_name: string | null; chat_display_name?: string | null; email: string | null; avatar_url: string | null; account_status?: "active" | "deactivated" | "deleted" };
type Group = { id: string; name: string; created_by: string; created_at: string };
type Member = { group_id: string; user_id: string; role: "admin" | "member"; joined_at: string; left_at: string | null };
type GroupMessage = { id: string; group_id: string; sender_id: string; body: string; created_at: string; deleted_for_everyone: boolean; reply_to?: string | null };
type GroupReaction = { id: string; message_id: string; group_id: string; user_id: string; emoji: string };
type Attachment = { name: string; path: string; mime: string; size: number; kind: "image" | "video" | "audio" | "file" };
type CallInvite = { id: string; session_id: string; group_id: string; caller_id: string; recipient_id: string; peer_id: string; media_type: "audio" | "video"; status: string };
type CallParticipant = { session_id: string; user_id: string; peer_id: string };

const groupCacheKey = (userId: string, key: string) => "grandLumenGroupCache:" + userId + ":" + key;
const readGroupCache = <T,>(userId: string, key: string): T | null => { try { const raw = localStorage.getItem(groupCacheKey(userId, key)); return raw ? JSON.parse(raw) as T : null; } catch { return null; } };
const writeGroupCache = (userId: string, key: string, value: unknown) => { try { localStorage.setItem(groupCacheKey(userId, key), JSON.stringify(value)); } catch {} };

const prefix = "GLGROUPATTACH:";
const readAttachment = (body: string): Attachment | null => {
  if (!body.startsWith(prefix)) return null;
  try { return JSON.parse(body.slice(prefix.length)) as Attachment; } catch { return null; }
};

export default function GroupChatWorkspace({ userId, connections, profiles, onOpenPrivateChat }: { userId: string; connections: Connection[]; profiles: Record<string, Profile>; onOpenPrivateChat: (connection: Connection) => void }) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [opened, setOpened] = useState(false);
  const [groupProfiles, setGroupProfiles] = useState<Record<string, Profile>>({});
  const [members, setMembers] = useState<Record<string, Member[]>>({});
  const [selected, setSelected] = useState<Group | null>(null);
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [replyTarget, setReplyTarget] = useState<GroupMessage | null>(null);
  const [reactions, setReactions] = useState<GroupReaction[]>([]);
  const [hiddenIds, setHiddenIds] = useState<string[]>([]);
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState("");
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [notice, setNotice] = useState("");
  const noticeTimerRef = useRef<number | null>(null);
  const showNotice = useCallback((message: string) => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    if (message) noticeTimerRef.current = window.setTimeout(() => setNotice(""), 1000);
  }, []);
  useEffect(() => () => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
  }, []);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [groupName, setGroupName] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<string[]>([]);
  const [addableMembers, setAddableMembers] = useState<string[]>([]);
  const [addPeopleLoading, setAddPeopleLoading] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [messageMenu, setMessageMenu] = useState<GroupMessage | null>(null);
  const [clearConfirm, setClearConfirm] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [incomingCall, setIncomingCall] = useState<CallInvite | null>(null);
  const [activeCall, setActiveCall] = useState<{ id: string; groupId: string; mediaType: "audio" | "video"; hostId: string } | null>(null);
  const [callStatus, setCallStatus] = useState("");
  const [localStream, setLocalStream] = useState<MediaStream | null>(null);
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [callParticipants, setCallParticipants] = useState<CallParticipant[]>([]);
  const [callBusy, setCallBusy] = useState(false);
  const messageListRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordingStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const pressTimerRef = useRef<number | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const peerRef = useRef<Peer | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const callsRef = useRef<Record<string, any>>({});
  const peerUsersRef = useRef<Record<string, string>>({});
  const calledPeersRef = useRef<Set<string>>(new Set());

  const connectedIds = connections.map(item => item.user_low === userId ? item.user_high : item.user_low);
  const availableMembers = Array.from(new Set(connectedIds)).filter(id => id !== userId);
  const activeMembers = selected ? (members[selected.id] || []).filter(item => !item.left_at) : [];
  const isAdmin = activeMembers.some(item => item.user_id === userId && item.role === "admin");

  const loadGroups = useCallback(async () => {
    if (!supabase || !userId) return;
    setLoading(true);
    const membershipResult = await supabase.from("grand_lumen_group_chat_members").select("group_id,user_id,role,joined_at,left_at").eq("user_id", userId).is("left_at", null).order("joined_at", { ascending: false });
    if (membershipResult.error) {
      const cached = readGroupCache<{groups:Group[];members:Record<string,Member[]>;profiles:Record<string,Profile>}>(userId, "list");
      if (cached) { setGroups(cached.groups || []); setMembers(cached.members || {}); setGroupProfiles(cached.profiles || {}); showNotice("Offline mode: showing saved groups and members."); }
      else showNotice("Your groups could not load. Open Group Chat online once to save them for offline use.");
      setLoading(false);
      return;
    }
    const mine = (membershipResult.data || []) as Member[];
    if (!mine.length) {
      setGroups([]);
      setMembers({});
      setLoading(false);
      return;
    }
    const ids = mine.map(item => item.group_id);
    const [groupResult, memberResult] = await Promise.all([
      supabase.from("grand_lumen_group_chats").select("id,name,created_by,created_at").in("id", ids).order("updated_at", { ascending: false }),
      supabase.from("grand_lumen_group_chat_members").select("group_id,user_id,role,joined_at,left_at").in("group_id", ids)
    ]);
    if (groupResult.error) showNotice(groupResult.error.message);
    if (memberResult.error) showNotice(memberResult.error.message);
    setGroups((groupResult.data || []) as Group[]);
    const grouped: Record<string, Member[]> = {};
    for (const member of (memberResult.data || []) as Member[]) grouped[member.group_id] = [...(grouped[member.group_id] || []), member];
    setMembers(grouped);
    writeGroupCache(userId, "list", { groups: (groupResult.data || []) as Group[], members: grouped, profiles: groupProfiles });
    setLoading(false);
    const profileIds = Array.from(new Set((memberResult.data || []).map(item => String(item.user_id))));
    if (profileIds.length) {
      const profileResult = await supabase.from("grand_lumen_profiles").select("id,display_name,email,avatar_url").in("id", profileIds);
      if (profileResult.error) {
        showNotice("Unable to load group member account details: " + profileResult.error.message);
        setGroupProfiles({});
      } else {
        const nextProfiles = Object.fromEntries(((profileResult.data || []) as Profile[]).map(profile => [profile.id, profile]));
        const chatNameResult = await supabase.from("grand_lumen_profiles").select("id,chat_display_name").in("id", profileIds);
        if (!chatNameResult.error) {
          for (const profile of chatNameResult.data || []) {
            if (nextProfiles[profile.id]) nextProfiles[profile.id] = { ...nextProfiles[profile.id], chat_display_name: profile.chat_display_name };
          }
        }
        const statusResult = await supabase.from("grand_lumen_profiles").select("id,account_status").in("id", profileIds);
        if (!statusResult.error) {
          for (const status of statusResult.data || []) {
            if (nextProfiles[status.id]) nextProfiles[status.id] = { ...nextProfiles[status.id], account_status: status.account_status };
          }
        }
        setGroupProfiles(nextProfiles);
        writeGroupCache(userId, "list", { groups: (groupResult.data || []) as Group[], members: grouped, profiles: nextProfiles });
      }
    }
  }, [userId]);

  useEffect(() => { void loadGroups(); }, [loadGroups]);

  useEffect(() => {
    if (!supabase || !userId) return;
    let active = true;
    const key = "grandLumenGroupAddedSeen:" + userId;
    const seen = new Set<string>(JSON.parse(localStorage.getItem(key) || "[]") as string[]);
    const loadRecentAddition = async () => {
      const result = await supabase!.from("grand_lumen_group_chat_members").select("group_id,added_by,joined_at").eq("user_id", userId).is("left_at", null).neq("added_by", userId).order("joined_at", { ascending: false }).limit(30);
      if (!active || result.error) return;
      const latest = (result.data || []).find(item => !seen.has(String(item.group_id)));
      if (!latest) return;
      const group = await supabase!.from("grand_lumen_group_chats").select("id,name,created_by,created_at").eq("id", latest.group_id).maybeSingle();
      if (!active || !group.data) return;
      seen.add(String(latest.group_id));
      localStorage.setItem(key, JSON.stringify(Array.from(seen)));
      setOpened(true);
      setSelected(group.data as Group);
      setRenameValue(group.data.name);
      showNotice("You have been added to " + group.data.name + ".");
    };
    void loadRecentAddition();
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!supabase || !userId) return;
    let active = true;
    const loadPendingCall = async () => {
      const inviteResult = await supabase!.from("grand_lumen_group_call_invites").select("*").eq("recipient_id", userId).eq("status", "pending").order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!active || inviteResult.error || !inviteResult.data) return;
      const sessionResult = await supabase!.from("grand_lumen_group_call_sessions").select("status").eq("id", inviteResult.data.session_id).maybeSingle();
      if (!active || sessionResult.data?.status !== "active") return;
      const groupResult = await supabase!.from("grand_lumen_group_chats").select("id,name,created_by,created_at").eq("id", inviteResult.data.group_id).maybeSingle();
      if (!active) return;
      setIncomingCall(inviteResult.data as CallInvite);
      if (groupResult.data) {
        setOpened(true);
        setSelected(groupResult.data as Group);
        setRenameValue(groupResult.data.name);
      }
    };
    void loadPendingCall();
    return () => { active = false; };
  }, [userId]);

  useEffect(() => {
    if (!supabase) return;
    const channel = supabase.channel("grand-lumen-group-memberships-" + userId)
      .on("postgres_changes", { event: "*", schema: "public", table: "grand_lumen_group_chat_members", filter: "user_id=eq." + userId }, () => void loadGroups())
      .on("postgres_changes", { event: "*", schema: "public", table: "grand_lumen_group_chat_members" }, () => void loadGroups())
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "grand_lumen_group_chat_members", filter: "user_id=eq." + userId }, payload => {
        const membership = payload.new as Member & { added_by: string | null };
        if (membership.user_id !== userId || membership.added_by === userId) return;
        void supabase!.from("grand_lumen_group_chats").select("id,name,created_by,created_at").eq("id", membership.group_id).maybeSingle().then(result => {
          if (!result.data) return;
          setOpened(true);
          setSelected(result.data as Group);
          setRenameValue(result.data.name);
          showNotice("You have been added to " + result.data.name + ".");
        });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "grand_lumen_group_chats" }, () => void loadGroups())
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "grand_lumen_group_call_invites", filter: "recipient_id=eq." + userId }, payload => {
        const invite = payload.new as CallInvite;
        if (invite.status === "pending") {
          setIncomingCall(invite);
          void supabase!.from("grand_lumen_group_chats").select("id,name,created_by,created_at").eq("id", invite.group_id).maybeSingle().then(result => {
            if (result.data) {
              setOpened(true);
              setSelected(result.data as Group);
              setRenameValue(result.data.name);
            }
          });
        }
      })
      .subscribe();
    return () => { void supabase?.removeChannel(channel); };
  }, [userId, loadGroups]);

  useEffect(() => {
    if (!selected || !supabase) {
      setMessages([]);
      setHiddenIds([]);
      return;
    }
    const client = supabase;
    let active = true;
    let channel: ReturnType<typeof client.channel> | null = null;
    const load = async () => {
      const messageResult = await client.from("grand_lumen_group_chat_messages").select("*").eq("group_id", selected.id).order("created_at", { ascending: true }).limit(500);
      if (!active) return;
      if (messageResult.error) {
        const cached = readGroupCache<{messages:GroupMessage[];hiddenIds:string[]}>(userId, "messages:" + selected.id);
        if (cached) { setMessages(cached.messages || []); setHiddenIds(cached.hiddenIds || []); showNotice("Offline mode: showing saved group messages."); }
        else showNotice("This group has no saved offline messages yet. Open it while online first.");
      } else {
        const rows = (messageResult.data || []) as GroupMessage[];
        setMessages(rows);
        writeGroupCache(userId, "messages:" + selected.id, { messages: rows, hiddenIds: [] });
        const ids = rows.map(item => item.id);
        if (ids.length) {
          const hiddenResult = await client.from("grand_lumen_group_message_hides").select("message_id").eq("user_id", userId).in("message_id", ids);
          if (!active) return;
          if (hiddenResult.error) showNotice(hiddenResult.error.message);
          else { const hidden = (hiddenResult.data || []).map(item => String(item.message_id)); setHiddenIds(hidden); writeGroupCache(userId, "messages:" + selected.id, { messages: rows, hiddenIds: hidden }); }
        } else {
          setHiddenIds([]);
        }
      }
      if (!active) return;
      channel = client.channel("grand-lumen-group-chat-" + selected.id + "-" + userId)
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "grand_lumen_group_chat_messages", filter: "group_id=eq." + selected.id }, payload => {
          const row = payload.new as GroupMessage;
          if (active) setMessages(current => current.some(item => item.id === row.id) ? current : [...current, row]);
        })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "grand_lumen_group_chat_messages", filter: "group_id=eq." + selected.id }, payload => {
          const row = payload.new as GroupMessage;
          if (active) setMessages(current => current.map(item => item.id === row.id ? row : item));
        })
        .subscribe();
    };
    void load();
    return () => { active = false; if (channel) void client.removeChannel(channel); };
  }, [selected?.id, userId]);

  useEffect(() => {
    if (!selected) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = previousOverflow; };
  }, [selected?.id]);

  useEffect(() => {
    if (!selected || !messageListRef.current) return;
    messageListRef.current.scrollTop = messageListRef.current.scrollHeight;
  }, [selected?.id, messages, hiddenIds]);

  useEffect(() => {
    if (!supabase || !activeCall) return;
    const sessionId = activeCall.id;
    let alive = true;
    const loadParticipants = async () => {
      const result = await supabase!.from("grand_lumen_group_call_participants").select("session_id,user_id,peer_id").eq("session_id", sessionId);
      if (alive && !result.error) setCallParticipants((result.data || []) as CallParticipant[]);
    };
    void loadParticipants();
    const channel = supabase.channel("grand-lumen-group-call-roster-" + sessionId + "-" + userId)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "grand_lumen_group_call_participants", filter: "session_id=eq." + sessionId }, payload => {
        const row = payload.new as CallParticipant;
        setCallParticipants(current => current.some(item => item.user_id === row.user_id) ? current : [...current, row]);
      })
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "grand_lumen_group_call_participants", filter: "session_id=eq." + sessionId }, payload => {
        const row = payload.old as CallParticipant;
        setCallParticipants(current => current.filter(item => item.user_id !== row.user_id));
      })
      .subscribe();
    return () => { alive = false; void supabase?.removeChannel(channel); };
  }, [activeCall?.id, userId]);

  useEffect(() => {
    if (!supabase || !messages.length) return;
    let active = true;
    const pending = messages.filter(message => !message.deleted_for_everyone && readAttachment(message.body) && !urls[message.id]);
    if (!pending.length) return;
    void Promise.all(pending.map(async message => {
      const attachment = readAttachment(message.body);
      if (!attachment) return null;
      const result = await supabase!.storage.from("grand-lumen-team-attachments").createSignedUrl(attachment.path, 3600);
      return result.data?.signedUrl ? [message.id, result.data.signedUrl] as const : null;
    })).then(results => {
      if (!active) return;
      const entries = results.filter((item): item is readonly [string, string] => Boolean(item));
      if (entries.length) setUrls(current => ({ ...current, ...Object.fromEntries(entries) }));
    });
    return () => { active = false; };
  }, [messages, urls]);

  useEffect(() => { if (selected && messages.length) writeGroupCache(userId, "messages:" + selected.id, { messages, hiddenIds }); }, [selected?.id, messages, hiddenIds, userId]);

  const toggleReaction = async (message: GroupMessage, emoji: string) => {
    if (!supabase || !selected) return;
    const existing = reactions.find(item => item.message_id === message.id && item.user_id === userId && item.emoji === emoji);
    const result = existing
      ? await supabase.from("grand_lumen_group_message_reactions").delete().eq("id", existing.id)
      : await supabase.from("grand_lumen_group_message_reactions").insert({ message_id: message.id, group_id: selected.id, user_id: userId, emoji });
    if (result.error) showNotice(result.error.message);
    else {
      const refreshed = await supabase.from("grand_lumen_group_message_reactions").select("*").eq("group_id", selected.id);
      if (!refreshed.error) setReactions((refreshed.data || []) as GroupReaction[]);
    }
  };

  useEffect(() => {
    if (!supabase || !selected) { setReactions([]); return; }
    let active = true;
    const load = async () => {
      const result = await supabase!.from("grand_lumen_group_message_reactions").select("*").eq("group_id", selected.id);
      if (active && !result.error) setReactions((result.data || []) as GroupReaction[]);
    };
    void load();
    const channel = supabase.channel("group-reactions-" + selected.id)
      .on("postgres_changes", { event: "*", schema: "public", table: "grand_lumen_group_message_reactions", filter: "group_id=eq." + selected.id }, () => void load())
      .subscribe();
    return () => { active = false; void supabase?.removeChannel(channel); };
  }, [selected?.id, userId]);

  const sendText = async () => {
    if (!supabase || !selected || !draft.trim() || busy) return;
    setBusy(true);
    const body = draft.trim();
    setDraft("");
    const result = await supabase.from("grand_lumen_group_chat_messages").insert({ group_id: selected.id, sender_id: userId, body, reply_to: replyTarget?.id || null }).select("*").single();
    if (result.error) { setDraft(body); showNotice(result.error.message); }
    else { setMessages(current => current.some(item => item.id === result.data.id) ? current : [...current, result.data as GroupMessage]); setReplyTarget(null); }
    setBusy(false);
  };

  const uploadFile = async (file: File, forcedKind?: Attachment["kind"]) => {
    if (!supabase || !selected || uploading) return;
    if (file.size > 50 * 1024 * 1024) { showNotice("Each attachment must be 50 MB or smaller."); return; }
    const mime = file.type || "application/octet-stream";
    const kind = forcedKind || (mime.startsWith("image/") ? "image" : mime.startsWith("video/") ? "video" : mime.startsWith("audio/") ? "audio" : "file");
    setUploading(true);
    showNotice("Uploading " + file.name + "…");
    try {
      const safeName = file.name.normalize("NFKD").replace(/[^a-zA-Z0-9._-]+/g, "-").slice(-100) || "attachment";
      const path = selected.id + "/" + userId + "/" + crypto.randomUUID() + "-" + safeName;
      const upload = await supabase.storage.from("grand-lumen-team-attachments").upload(path, file, { contentType: mime, upsert: false });
      if (upload.error) throw upload.error;
      const attachment: Attachment = { name: file.name, path, mime, size: file.size, kind };
      const result = await supabase.from("grand_lumen_group_chat_messages").insert({ group_id: selected.id, sender_id: userId, body: prefix + JSON.stringify(attachment) }).select("*").single();
      if (result.error) {
        await supabase.storage.from("grand-lumen-team-attachments").remove([path]);
        throw result.error;
      }
      const signed = await supabase.storage.from("grand-lumen-team-attachments").createSignedUrl(path, 3600);
      if (signed.data?.signedUrl) setUrls(current => ({ ...current, [result.data.id]: signed.data.signedUrl }));
      setMessages(current => current.some(item => item.id === result.data.id) ? current : [...current, result.data as GroupMessage]);
      showNotice("Attachment sent.");
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "The attachment could not be sent.");
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const startRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { showNotice("Audio recording is not supported by this browser."); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      recordingStreamRef.current = stream;
      chunksRef.current = [];
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = event => { if (event.data.size) chunksRef.current.push(event.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
        stream.getTracks().forEach(track => track.stop());
        recordingStreamRef.current = null;
        recorderRef.current = null;
        setRecording(false);
        if (blob.size) void uploadFile(new File([blob], "group-voice-" + Date.now() + ".webm", { type: blob.type }), "audio");
      };
      recorder.start();
      setRecording(true);
      showNotice("Recording voice message. Select Stop when finished.");
    } catch (error) { showNotice(error instanceof Error ? error.message : "Microphone access was not granted."); }
  };

  const deleteForMe = async (message: GroupMessage) => {
    if (!supabase) return;
    const result = await supabase.rpc("grand_lumen_hide_group_chat_message", { p_message_id: message.id });
    if (result.error) { showNotice(result.error.message); return; }
    setHiddenIds(current => current.includes(message.id) ? current : [...current, message.id]);
    setMessageMenu(null);
  };

  const deleteForEveryone = async (message: GroupMessage) => {
    if (!supabase || message.sender_id !== userId) return;
    const result = await supabase.rpc("grand_lumen_delete_group_chat_message_for_everyone", { p_message_id: message.id });
    if (result.error) { showNotice(result.error.message); return; }
    const attachment = readAttachment(message.body);
    if (attachment) {
      const removed = await supabase.storage.from("grand-lumen-team-attachments").remove([attachment.path]);
      if (removed.error) showNotice("Message deleted for everyone, but its attachment could not be removed from storage: " + removed.error.message);
    }
    setMessageMenu(null);
  };

  const clearForMe = async () => {
    if (!supabase || !selected) return;
    setBusy(true);
    const result = await supabase.rpc("grand_lumen_clear_group_chat_for_me", { p_group_id: selected.id });
    if (result.error) showNotice(result.error.message);
    else {
      setHiddenIds(current => Array.from(new Set([...current, ...messages.map(item => item.id)])));
      setClearConfirm(false);
      showNotice("Group chat cleared from your view only.");
    }
    setBusy(false);
  };

  const createGroup = async () => {
    if (!supabase || !groupName.trim() || busy) return;
    setBusy(true);
    const name = groupName.trim();
    const result = await supabase.rpc("grand_lumen_create_group_chat", { p_name: name, p_member_ids: selectedMembers });
    if (result.error) {
      showNotice(result.error.message);
      setBusy(false);
      return;
    }
    const fallback: Group = { id: String(result.data), name, created_by: userId, created_at: new Date().toISOString() };
    setOpened(true);
    setCreating(false);
    setGroupName("");
    setSelectedMembers([]);
    setSelected(fallback);
    setRenameValue(name);
    setShowSettings(false);
    showNotice("Group created. You are the admin and the first member of this group.");
    void loadGroups();
    const group = await supabase.from("grand_lumen_group_chats").select("id,name,created_by,created_at").eq("id", String(result.data)).maybeSingle();
    if (group.data) {
      setSelected(group.data as Group);
      setRenameValue(group.data.name);
    } else if (group.error) {
      showNotice("The group was created, but its details are still loading. " + group.error.message);
    }
    setBusy(false);
  };

  const openAddPeople = async () => {
    setShowAdd(true);
    setSelectedMembers([]);
    if (!supabase || !selected) return;
    setAddPeopleLoading(true);
    const connectionResult = await supabase.from("grand_lumen_team_connections").select("user_low,user_high");
    if (connectionResult.error) {
      showNotice("Your connected-people list could not load. " + connectionResult.error.message);
      setAddPeopleLoading(false);
      return;
    }
    const connected = Array.from(new Set(((connectionResult.data || []) as Connection[]).map(item => item.user_low === userId ? item.user_high : item.user_low))).filter(id => id !== userId && !(members[selected.id] || []).some(member => member.user_id === id && !member.left_at));
    setAddableMembers(connected);
    if (connected.length) {
      const profileResult = await supabase.from("grand_lumen_profiles").select("id,display_name,email,avatar_url").in("id", connected);
      if (!profileResult.error) setGroupProfiles(current => ({ ...current, ...Object.fromEntries(((profileResult.data || []) as Profile[]).map(profile => [profile.id, profile])) }));
    }
    setAddPeopleLoading(false);
  };

  const addMembers = async () => {
    if (!supabase || !selected || !selectedMembers.length || busy) return;
    setBusy(true);
    const result = await supabase.rpc("grand_lumen_add_group_chat_members", { p_group_id: selected.id, p_member_ids: selectedMembers });
    if (result.error) showNotice(result.error.message);
    else {
      const names = selectedMembers.map(id => profiles[id]?.display_name || profiles[id]?.email || "a connected member");
      await supabase.from("grand_lumen_group_chat_messages").insert({ group_id: selected.id, sender_id: userId, body: "Added " + names.join(", ") + " to the group." });
      setSelectedMembers([]);
      setShowAdd(false);
      await loadGroups();
      showNotice("Selected members have been added and can now open this group on their devices.");
    }
    setBusy(false);
  };

  const renameGroup = async () => {
    if (!supabase || !selected || !renameValue.trim()) return;
    setBusy(true);
    const result = await supabase.rpc("grand_lumen_rename_group_chat", { p_group_id: selected.id, p_name: renameValue.trim() });
    if (result.error) showNotice(result.error.message);
    else {
      const next = { ...selected, name: renameValue.trim() };
      setSelected(next);
      setGroups(current => current.map(item => item.id === selected.id ? next : item));
      showNotice("Group name updated.");
    }
    setBusy(false);
  };

  const removeMember = async (memberId: string) => {
    if (!supabase || !selected) return;
    const name = profiles[memberId]?.display_name || "this member";
    if (!window.confirm("Remove " + name + " from this group?")) return;
    const result = await supabase.rpc("grand_lumen_remove_group_chat_member", { p_group_id: selected.id, p_member_id: memberId });
    if (result.error) showNotice(result.error.message);
    else { await loadGroups(); showNotice(name + " has been removed from the group."); }
  };

  const leaveGroup = async () => {
    if (!supabase || !selected) return;
    if (!window.confirm("Leave " + selected.name + "? You will no longer receive its messages.")) return;
    const result = await supabase.rpc("grand_lumen_leave_group_chat", { p_group_id: selected.id });
    if (result.error) showNotice(result.error.message);
    else { setSelected(null); await loadGroups(); showNotice("You have left the group."); }
  };

  const connectPeer = (peer: Peer, remote: CallParticipant, stream: MediaStream, mediaType: "audio" | "video") => {
    if (remote.user_id === userId || calledPeersRef.current.has(remote.peer_id)) return;
    calledPeersRef.current.add(remote.peer_id);
    peerUsersRef.current[remote.peer_id] = remote.user_id;
    const call = peer.call(remote.peer_id, stream, { metadata: { mediaType } });
    callsRef.current[remote.peer_id] = call;
    call.on("stream", (remoteStream: MediaStream) => setRemoteStreams(current => ({ ...current, [remote.peer_id]: remoteStream })));
    call.on("close", () => setRemoteStreams(current => { const next = { ...current }; delete next[remote.peer_id]; return next; }));
  };

  const setupPeer = async (sessionId: string, groupId: string, mediaType: "audio" | "video", initialPeerId?: string) => {
    if (!supabase || !navigator.mediaDevices?.getUserMedia) throw new Error("Group calls require HTTPS and browser microphone/camera support.");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mediaType === "video" });
    localStreamRef.current = stream;
    setLocalStream(stream);
    const peer = new Peer();
    peerRef.current = peer;
    calledPeersRef.current = new Set();
    peer.on("error", error => showNotice("Group call connection error: " + error.message));
    peer.on("call", call => {
      const local = localStreamRef.current;
      if (!local) { call.close(); return; }
      call.answer(local);
      call.on("stream", (remoteStream: MediaStream) => setRemoteStreams(current => ({ ...current, [call.peer]: remoteStream })));
      call.on("close", () => setRemoteStreams(current => { const next = { ...current }; delete next[call.peer]; return next; }));
    });
    peer.on("open", async peerId => {
      const participant: CallParticipant = { session_id: sessionId, user_id: userId, peer_id: peerId };
      const inserted = await supabase!.from("grand_lumen_group_call_participants").upsert(participant, { onConflict: "session_id,user_id" });
      if (inserted.error) { showNotice(inserted.error.message); return; }
      const existing = await supabase!.from("grand_lumen_group_call_participants").select("session_id,user_id,peer_id").eq("session_id", sessionId);
      if (existing.error) { showNotice(existing.error.message); return; }
      const rows = (existing.data || []) as CallParticipant[];
      setCallParticipants(rows);
      for (const row of rows) connectPeer(peer, row, stream, mediaType);

    });
    if (initialPeerId) peer.on("open", () => { peerUsersRef.current[initialPeerId] = "group-host"; });
    return stream;
  };

  const startGroupCall = async (mediaType: "audio" | "video") => {
    if (!supabase || !selected || callBusy) return;
    setCallBusy(true);
    try {
      const session = await supabase.from("grand_lumen_group_call_sessions").insert({ group_id: selected.id, host_id: userId, media_type: mediaType }).select("id").single();
      if (session.error) throw session.error;
      const peer = new Peer();
      peerRef.current = peer;
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: mediaType === "video" });
      localStreamRef.current = stream;
      setLocalStream(stream);
      peer.on("error", error => showNotice("Group call connection error: " + error.message));
      peer.on("call", call => {
        const local = localStreamRef.current;
        if (!local) { call.close(); return; }
        call.answer(local);
        call.on("stream", (remoteStream: MediaStream) => setRemoteStreams(current => ({ ...current, [call.peer]: remoteStream })));
        call.on("close", () => setRemoteStreams(current => { const next = { ...current }; delete next[call.peer]; return next; }));
      });
      peer.on("open", async peerId => {
        const inserted = await supabase!.from("grand_lumen_group_call_participants").insert({ session_id: session.data.id, user_id: userId, peer_id: peerId });
        if (inserted.error) { showNotice(inserted.error.message); return; }
        const otherIds = activeMembers.filter(member => member.user_id !== userId).map(member => member.user_id);
        if (otherIds.length) {
          const invites = otherIds.map(recipientId => ({ session_id: session.data.id, group_id: selected.id, caller_id: userId, recipient_id: recipientId, peer_id: peerId, media_type: mediaType }));
          const inviteResult = await supabase!.from("grand_lumen_group_call_invites").insert(invites);
          if (inviteResult.error) showNotice(inviteResult.error.message);
        }
      });
      setActiveCall({ id: session.data.id, groupId: selected.id, mediaType, hostId: userId });
      setCallStatus("Calling group members…");
      const sessionChannel = supabase.channel("grand-lumen-group-call-session-" + session.data.id)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "grand_lumen_group_call_sessions", filter: "id=eq." + session.data.id }, payload => {
          if ((payload.new as any).status === "ended") void endGroupCall(false);
        }).subscribe();
      (peer as any).__sessionChannel = sessionChannel;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "The group call could not start.");
      await endGroupCall(false);
    } finally { setCallBusy(false); }
  };

  const acceptGroupCall = async () => {
    if (!supabase || !incomingCall || callBusy) return;
    const invite = incomingCall;
    setCallBusy(true);
    try {
      const sessionResult = await supabase.from("grand_lumen_group_call_sessions").select("id,group_id,host_id,media_type,status").eq("id", invite.session_id).single();
      if (sessionResult.error) throw sessionResult.error;
      if (sessionResult.data.status !== "active") throw new Error("This group call has already ended.");
      const setup = await setupPeer(invite.session_id, invite.group_id, invite.media_type, invite.peer_id);
      const update = await supabase.from("grand_lumen_group_call_invites").update({ status: "accepted" }).eq("id", invite.id).eq("recipient_id", userId);
      if (update.error) throw update.error;
      setActiveCall({ id: invite.session_id, groupId: invite.group_id, mediaType: invite.media_type, hostId: invite.caller_id });
      setIncomingCall(null);
      setCallStatus("Connected to group call");
      const channel = supabase.channel("grand-lumen-group-call-session-" + invite.session_id + "-" + userId)
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "grand_lumen_group_call_sessions", filter: "id=eq." + invite.session_id }, payload => {
          if ((payload.new as any).status === "ended") void endGroupCall(false);
        }).subscribe();
      (peerRef.current as any).__sessionChannel = channel;
    } catch (error) {
      showNotice(error instanceof Error ? error.message : "Could not join the group call.");
      await endGroupCall(false);
    } finally { setCallBusy(false); }
  };

  const endGroupCall = async (updateServer = true) => {
    if (supabase && activeCall && updateServer && activeCall.hostId === userId) await supabase.from("grand_lumen_group_call_sessions").update({ status: "ended" }).eq("id", activeCall.id);
    if (supabase && activeCall) await supabase.from("grand_lumen_group_call_participants").delete().eq("session_id", activeCall.id).eq("user_id", userId);
    Object.values(callsRef.current).forEach(call => call.close());
    callsRef.current = {};
    peerRef.current?.destroy();
    const peer = peerRef.current as any;
    if (peer?.__sessionChannel) void supabase?.removeChannel(peer.__sessionChannel);
    peerRef.current = null;
    localStreamRef.current?.getTracks().forEach(track => track.stop());
    localStreamRef.current = null;
    setLocalStream(null);
    setRemoteStreams({});
    setActiveCall(null);
    setCallParticipants([]);
    setCallStatus("");
  };

  useEffect(() => () => {
    recordingStreamRef.current?.getTracks().forEach(track => track.stop());
    localStreamRef.current?.getTracks().forEach(track => track.stop());
    peerRef.current?.destroy();
  }, []);

  const beginPress = (message: GroupMessage) => {
    if (message.deleted_for_everyone) return;
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = window.setTimeout(() => setMessageMenu(message), 550);
  };

  const cancelPress = () => {
    if (pressTimerRef.current) window.clearTimeout(pressTimerRef.current);
    pressTimerRef.current = null;
  };

  const memberName = (id: string) => profiles[id]?.chat_display_name || groupProfiles[id]?.chat_display_name || profiles[id]?.display_name || groupProfiles[id]?.display_name || "Grand Lumen member";
  const beginMessageTouch = (message: GroupMessage, event: React.TouchEvent<HTMLElement>) => {
    const touch = event.touches[0];
    swipeStartRef.current = { x: touch.clientX, y: touch.clientY };
    beginPress(message);
  };
  const finishMessageTouch = (message: GroupMessage, event: React.TouchEvent<HTMLElement>) => {
    cancelPress();
    const start = swipeStartRef.current;
    const touch = event.changedTouches[0];
    swipeStartRef.current = null;
    if (!start || message.sender_id === userId || message.deleted_for_everyone) return;
    const deltaX = touch.clientX - start.x;
    const deltaY = Math.abs(touch.clientY - start.y);
    if (Math.abs(deltaX) < 72 || deltaY > 55) return;
    const connection = connections.find(item => item.user_low === message.sender_id && item.user_high === userId || item.user_high === message.sender_id && item.user_low === userId);
    if (!connection) { showNotice("You need an active connection with this member to open a private conversation."); return; }
    onOpenPrivateChat(connection);
  };

  return <section className="group-chat-module">
    <button className="group-chat-launch" onClick={() => { setOpened(value => !value); setSelected(null); setCreating(false); setShowSettings(false); }}>
      <span className="group-chat-launch-icon"><UserRound size={25}/><UserRound size={25}/><UserRound size={25}/></span>
      <span><b>Group Chat</b><small>Bring your connected people into one conversation</small></span>
      <span className="group-chat-launch-count">{groups.length} groups</span>
    </button>
    {opened && !selected && !creating && <div className="group-chat-list-panel">
      <div className="group-chat-panel-heading"><div><span className="eyebrow">YOUR GROUPS</span><h3>Group conversations</h3></div><button className="team-primary" onClick={() => setCreating(true)}><Plus size={15}/> Create group</button></div>
      {notice && <div className="team-notice">{notice}</div>}
      {loading ? <p className="team-muted">Loading your groups…</p> : groups.length ? <div className="group-chat-list">{groups.map(group => {
        const groupMembers = (members[group.id] || []).filter(item => !item.left_at);
        return <button type="button" className="group-chat-list-item" key={group.id} onClick={() => { setOpened(true); setCreating(false); setSelected(group); setRenameValue(group.name); setShowSettings(false); setShowAdd(false); setNotice(""); setMessages([]); setHiddenIds([]); }}>
          <span className="group-chat-avatar"><Users size={20}/></span><span><b>{group.name}</b><small>{groupMembers.length} members · {groupMembers.some(item => item.user_id === userId && item.role === "admin") ? "Admin" : "Member"}</small></span><ChevronDown size={16}/>
        </button>;
      })}</div> : <div className="group-chat-empty"><span className="group-chat-empty-icon"><Users size={28}/></span><b>No group chats yet</b><p>Create a group, choose people from your connections and start talking together.</p><button className="team-primary" onClick={() => setCreating(true)}><Plus size={15}/> Create your first group</button></div>}
    </div>}
    {opened && creating && <div className="group-chat-create-panel">
      <div className="group-chat-panel-heading"><div><span className="eyebrow">NEW GROUP</span><h3>Create a group chat</h3></div><button className="team-secondary" onClick={() => setCreating(false)}><X size={16}/></button></div>
      <label>Group name<input value={groupName} onChange={event => setGroupName(event.target.value)} maxLength={80} placeholder="e.g. Project 2.2 or Group of Ninjas"/></label>
      <div className="group-chat-member-picker"><div><b>Add connected people</b><small>{selectedMembers.length} selected</small></div>{availableMembers.length ? availableMembers.map(id => <label key={id}><input type="checkbox" checked={selectedMembers.includes(id)} onChange={event => setSelectedMembers(current => event.target.checked ? [...current,id] : current.filter(value => value !== id))}/><span className="group-chat-member-avatar">{memberName(id).slice(0,1).toUpperCase()}</span><span><b>{memberName(id)}</b><small>{profiles[id]?.email || "Connected member"}</small></span></label>) : <p className="team-muted">Connect with people first. Your connected accounts will appear here.</p>}</div>
      <button className="team-primary" disabled={busy || !groupName.trim()} onClick={() => void createGroup()}>{busy ? "Creating…" : "Create group"}</button>
    </div>}
    {selected && createPortal(<section className="group-chat-fullscreen" role="dialog" aria-modal="true" aria-label={selected.name}>
      <header className="group-chat-header"><div className="group-chat-header-title"><button className="team-secondary" onClick={() => { setSelected(null); setShowSettings(false); setNotice(""); }}><ArrowLeft size={16}/></button><span className="group-chat-avatar"><Users size={20}/></span><div><b>{selected.name}</b><small>{activeMembers.length} members · {isAdmin ? "Group admin" : "Group member"}</small></div></div>
        {showSettings ? <div className="group-chat-header-actions"><button className="team-secondary" onClick={() => { setShowSettings(false); setShowAdd(false); }}><ArrowLeft size={15}/> Back to chat</button></div> : <div className="group-chat-header-actions"><button className="team-secondary" onClick={() => void startGroupCall("audio")} disabled={callBusy}><Phone size={15}/> Audio call</button><button className="team-secondary" onClick={() => void startGroupCall("video")} disabled={callBusy}><Video size={15}/> Video call</button><button className="team-secondary" onClick={() => setShowSettings(true)}><Settings size={15}/></button></div>}
      </header>
      {showSettings ? <div className="group-chat-settings-screen">
        <div className="group-chat-settings-top"><div><b>Group settings</b><small>{selected.name}</small></div></div>
        {isAdmin && <div className="group-chat-rename"><input value={renameValue} onChange={event => setRenameValue(event.target.value)} maxLength={80}/><button className="team-secondary" onClick={() => void renameGroup()} disabled={busy || !renameValue.trim()}>Save name</button></div>}
        <div className="group-chat-settings-members"><div><b>Members · {activeMembers.length}</b><button className="team-secondary" type="button" onClick={() => void openAddPeople()}><UserPlus size={14}/> Add people</button></div>
          {showAdd && <div className="group-chat-member-picker group-chat-add-picker">{addPeopleLoading ? <p className="team-muted">Loading your connected people…</p> : addableMembers.length ? addableMembers.map(id => <label key={id}><input type="checkbox" checked={selectedMembers.includes(id)} onChange={event => setSelectedMembers(current => event.target.checked ? [...current,id] : current.filter(value => value !== id))}/><span className="group-chat-member-avatar">{memberName(id).slice(0,1).toUpperCase()}</span><span><b>{groupProfiles[id]?.display_name || groupProfiles[id]?.email || profiles[id]?.display_name || profiles[id]?.email || "Account unavailable"}</b><small>{groupProfiles[id]?.email || profiles[id]?.email || "Connected member"}</small></span></label>) : <p className="team-muted">All your connected people are already in this group.</p>}<button className="team-primary" disabled={busy || addPeopleLoading || !selectedMembers.length} onClick={() => void addMembers()}>{busy ? "Adding…" : "Add selected people"}</button></div>}
          {activeMembers.map(member => <div key={member.user_id}><span className="group-chat-member-avatar">{memberName(member.user_id).slice(0,1).toUpperCase()}</span><span><b>{memberName(member.user_id)}{member.user_id === userId ? " (You)" : ""}</b><small>{groupProfiles[member.user_id]?.email || profiles[member.user_id]?.email || "Email unavailable"} · {member.role === "admin" ? "Admin" : "Member"}</small></span>{isAdmin && member.role !== "admin" && <button onClick={() => void removeMember(member.user_id)} aria-label="Remove member"><Trash2 size={14}/></button>}</div>)}
        </div>
        <button className="group-chat-leave" onClick={() => void leaveGroup()}>Leave group</button>
      </div> : <>
      {notice && <div className="team-notice group-chat-notice" role="status">{notice}</div>}
      {incomingCall && incomingCall.group_id === selected.id && !activeCall && <div className="group-chat-call-invite"><div><b>Incoming group {incomingCall.media_type} call</b><small>{memberName(incomingCall.caller_id)} is inviting you to join.</small></div><button className="team-primary" disabled={callBusy} onClick={() => void acceptGroupCall()}>Join call</button><button className="team-secondary" onClick={() => { void supabase?.from("grand_lumen_group_call_invites").update({ status: "declined" }).eq("id", incomingCall.id); setIncomingCall(null); }}>Decline</button></div>}
      {activeCall && <div className="group-chat-call-panel"><div><b>{activeCall.mediaType === "video" ? "Video" : "Audio"} call · {callStatus}</b><small>{callParticipants.length || 1} connected participants</small></div><div className="group-chat-call-streams">{localStream && <video autoPlay muted playsInline ref={element => { if (element && element.srcObject !== localStream) element.srcObject = localStream; }}/>}{Object.entries(remoteStreams).map(([id,stream]) => activeCall.mediaType === "video" ? <video key={id} autoPlay playsInline ref={element => { if (element && element.srcObject !== stream) element.srcObject = stream; }}/> : <audio key={id} autoPlay ref={element => { if (element && element.srcObject !== stream) element.srcObject = stream; }}/>)}</div><button className="team-danger" onClick={() => void endGroupCall()}>Leave call</button></div>}
      <div className="group-chat-messages" ref={messageListRef}>{messages.filter(message => !hiddenIds.includes(message.id)).map(message => {
        const own = message.sender_id === userId;
        const attachment = readAttachment(message.body);
        const url = urls[message.id];
        return <article key={message.id} className={"group-chat-message" + (own ? " own" : "") + (message.deleted_for_everyone ? " deleted" : "")} onContextMenu={event => { event.preventDefault(); if (!message.deleted_for_everyone) setMessageMenu(message); }} onTouchStart={event => beginMessageTouch(message, event)} onTouchEnd={event => finishMessageTouch(message, event)} onTouchMove={event => { if (swipeStartRef.current && Math.abs(event.touches[0].clientX - swipeStartRef.current.x) > 12) cancelPress(); }} onTouchCancel={() => { cancelPress(); swipeStartRef.current = null; }}>
          {(() => { const deletedAccount = groupProfiles[message.sender_id]?.account_status === "deleted" || profiles[message.sender_id]?.account_status === "deleted"; return <>{!message.deleted_for_everyone && <><b className="group-chat-sender">{deletedAccount ? "Deleted account" : memberName(message.sender_id)}</b></>}<div className="account-deleted-wrap"><div className={"account-deleted-content" + (deletedAccount ? " blurred" : "")}>{message.reply_to && messages.find(item => item.id === message.reply_to) && <div className="team-reply-preview">↪ {messages.find(item => item.id === message.reply_to)?.body.slice(0,180)}</div>}{message.deleted_for_everyone ? <p>This message was deleted</p> : attachment ? <div className="team-attachment">
            {attachment.kind === "image" && (url ? <a href={url} target="_blank" rel="noreferrer"><img src={url} alt={attachment.name}/></a> : <span>Loading image…</span>)}
            {attachment.kind === "video" && (url ? <video src={url} controls preload="metadata"/> : <span>Loading video…</span>)}
            {attachment.kind === "audio" && (url ? <AudioMessagePlayer src={url} name={attachment.name}/> : <span>Loading audio…</span>)}
            {attachment.kind === "file" && <div className="team-attachment-file"><span>FILE</span><div><b>{attachment.name}</b><small>{(attachment.size / 1024 / 1024).toFixed(2)} MB</small></div>{url ? <a href={url} target="_blank" rel="noreferrer" download={attachment.name}>Open / download</a> : <span>Preparing…</span>}</div>}
          </div> : <p>{message.body}</p>}</div>{deletedAccount && <div className="account-deleted-overlay">Account Deleted</div>}</div><div className="team-message-tools"><button type="button" onClick={() => setReplyTarget(message)}>Reply</button>{["👍","❤️","😂","😮","👏"].map(emoji => <button type="button" key={emoji} onClick={() => void toggleReaction(message, emoji)}>{emoji}</button>)}</div>{!message.deleted_for_everyone && <div className={"team-message-delete-actions" + (own ? " own" : "")}><button type="button" onClick={() => void deleteForMe(message)}><span aria-hidden="true">▤</span> For me</button>{own && <button type="button" onClick={() => void deleteForEveryone(message)}><span aria-hidden="true">×</span> For everyone</button>}</div>}<div className="team-reaction-list">{Object.entries(reactions.filter(item => item.message_id === message.id).reduce<Record<string, number>>((acc,item) => { acc[item.emoji] = (acc[item.emoji] || 0) + 1; return acc; }, {})).map(([emoji,count]) => <button type="button" key={emoji} onClick={() => void toggleReaction(message, emoji)}>{emoji} {count}</button>)}</div><small>{own ? "You" : deletedAccount ? "Deleted account" : memberName(message.sender_id)} · {new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</small></>; })()}
        </article>;
      })}{!messages.filter(message => !hiddenIds.includes(message.id)).length && <div className="group-chat-first-message"><Users size={28}/><b>This is the beginning of {selected.name}</b><span>Send the first message to everyone in this group.</span></div>}</div>
      {messageMenu && <div className="team-message-menu-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setMessageMenu(null); }}><section className="team-message-menu" role="dialog" aria-modal="true" aria-label="Group message options"><span>MESSAGE OPTIONS</span><button onClick={() => void deleteForMe(messageMenu)}>Delete for me</button>{messageMenu.sender_id === userId && <button className="delete-everyone" onClick={() => void deleteForEveryone(messageMenu)}>Delete for everyone</button>}<button className="cancel" onClick={() => setMessageMenu(null)}>Cancel</button></section></div>}
      {clearConfirm && <div className="team-message-menu-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) setClearConfirm(false); }}><section className="team-message-menu"><span>CLEAR GROUP CHAT?</span><p>This removes messages from your view only. Other members keep their messages.</p><button onClick={() => void clearForMe()} disabled={busy}>{busy ? "Clearing…" : "Clear chat for me"}</button><button className="cancel" onClick={() => setClearConfirm(false)}>Cancel</button></section></div>}
      {replyTarget && <div className="team-reply-composer"><span>Replying to: {replyTarget.body.slice(0,140)}</span><button type="button" onClick={() => setReplyTarget(null)}>×</button></div>}<form className="group-chat-compose" onSubmit={event => { event.preventDefault(); void sendText(); }}>
        <button type="button" className="team-secondary team-emoji-toggle" onClick={() => setEmojiOpen(value => !value)} aria-label="Open emoji picker" title="Emojis"><SmilePlus size={18}/></button><input value={draft} onChange={event => setDraft(event.target.value)} maxLength={12000} placeholder="Message everyone…"/>
        <button className="team-primary" disabled={!draft.trim() || busy}><Send size={16}/></button>
        <input ref={fileInputRef} type="file" className="team-file-input" accept="image/*,video/*,audio/*,.pdf,.txt,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip" onChange={event => { const file = event.target.files?.[0]; if (file) void uploadFile(file); }}/>
        <button type="button" className="team-secondary team-attach-button" onClick={() => fileInputRef.current?.click()} disabled={uploading}><Paperclip size={16}/></button>
        <button type="button" className="team-secondary team-audio-button" onClick={() => recording ? recorderRef.current?.stop() : void startRecording()} disabled={uploading}><Mic size={16}/></button>
        <button type="button" className="team-secondary" onClick={() => setClearConfirm(true)} title="Clear chat for me"><Trash2 size={16}/></button>
      </form>
      {emojiOpen && <TeamChatEmojiPicker onSelect={emoji => setDraft(value => value + emoji)} onClose={() => setEmojiOpen(false)} />}
      <div className="group-chat-footnote">Messages and attachments are shared with active group members. Swipe a member’s message sideways to open a private chat, or long-press for message options.</div>
      </>}
    </section>, document.body)}
  </section>;
}
