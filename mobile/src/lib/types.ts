export interface UserSummary {
  id: number;
  handle: string;
  displayName: string;
  avatarColor: string;
  avatarUrl: string | null;
}

export interface Me extends UserSummary {
  bio: string;
}

export interface Video {
  id: number;
  author: UserSummary;
  caption: string;
  soundName: string;
  tags: string[];
  videoUrl: string;
  thumbnailUrl: string | null;
  durationMs: number;
  likeCount: number;
  commentCount: number;
  saveCount: number;
  shareCount: number;
  viewCount: number;
  createdAt: string;
  likedByMe: boolean;
  savedByMe: boolean;
  followingAuthor: boolean;
  repostedByMe: boolean;
  visibility: PublishOptions['visibility'];
  kind: PublishOptions['kind'];
  mediaType: 'video' | 'photo';
  isDraft: boolean;
  resumePositionMs: number;
  lastViewedAt: string | null;
  allowDuets: boolean;
  allowBranches: boolean;
  hasBranches: boolean;
  coauthor: VideoPerson | null;
  people: VideoPerson[];
  poll: Poll | null;
  replyTo: { id: number; videoId: number; body: string; handle: string } | null;
  quoted: { id: number; handle: string; caption: string } | null;
  paired: { id: number; handle: string; caption: string } | null;
  duet: { id: number; videoUrl: string; handle: string } | null;
  /** Client-only: unique key of this entry in a feed list. */
  listKey?: string;
  promotionToken?: string;
  recommendation?: { reason: 'yours' | 'interest' | 'popular' | 'explore' | 'promoted'; score: number };
}

export type Store = 'apple' | 'google';

export interface Promotion {
  videoId: number;
  store: Store;
  active: boolean;
  revoked: boolean;
  startsAt: string;
  endsAt: string;
  reach: number;
}

export interface PromotionStatus {
  personal: boolean;
  productId: string;
  environment: 'production' | 'sandbox' | 'off';
  stores: Store[];
  latest: Promotion | null;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Comment {
  id: number;
  videoId: number;
  parentId: number | null;
  body: string;
  likeCount: number;
  replyCount: number;
  createdAt: string;
  likedByMe: boolean;
  author: UserSummary;
}

export interface Profile extends Me {
  followingCount: number;
  followerCount: number;
  likeCount: number;
  videoCount: number;
  isMe: boolean;
  isFollowing: boolean;
  followsYou: boolean;
}

export interface Person extends Me {
  followerCount: number;
  isFollowing: boolean;
  followsYou: boolean;
}

export interface Notification {
  id: number;
  type: 'like' | 'comment' | 'reply' | 'follow' | 'repost';
  createdAt: string;
  read: boolean;
  actor: UserSummary;
  iFollowActor: boolean;
  videoId: number | null;
  videoThumbnailUrl: string | null;
  commentId: number | null;
  commentBody: string | null;
}

export interface Interests {
  tags: { slug: string; label: string; likes: number; completes: number; score: number; share: number }[];
  totalSignals: number;
  explorationRate: number;
}

export interface Counters {
  likeCount: number;
  saveCount: number;
  shareCount: number;
  commentCount: number;
  viewCount: number;
}

export type ProfileTab = 'videos' | 'saved' | 'liked' | 'reposts';


export interface PublishOptions {
  visibility: 'public' | 'close_friends';
  kind: 'video' | 'story';
  allowDuets: boolean;
  allowBranches: boolean;
  scheduledAt: string | null;
  coauthor: string;
  people: string[];
  poll: { question: string; options: string[] } | null;
  duetSourceId: number | null;
  replyCommentId: number | null;
  loopParentId: number | null;
  loopLabel: string;
  revealPairId: number | null;
}

export interface VideoPerson {
  id: number;
  handle: string;
  displayName: string;
}

export interface Poll {
  question: string;
  votedSlot: number | null;
  options: { slot: number; label: string; votes: number }[];
}

export interface LoopMap {
  rootId: number;
  items: { id: number; parentId: number | null; label: string | null; depth: number; handle: string; caption: string }[];
}

export interface Analytics {
  views: number;
  averageWatchMs: number;
  completionRate: number;
  days: { day: string; views: number }[];
}

export interface RevealPair {
  id: number;
  topic: string;
  otherHandle: string;
  submitted: boolean;
  ownVideoId: number | null;
  partnerSubmitted: boolean;
  confirmed: boolean;
  revealedVideoId: number | null;
}

export interface WatchRoom {
  video: Video;
  hostId: number;
  positionMs: number;
  playing: boolean;
  updatedAt: string;
  serverNow: string;
}

export interface TimedReaction {
  id: number;
  positionMs: number;
  kind: 'text' | 'sticker' | 'audio';
  body: string | null;
  handle: string;
  audioUrl: string | null;
}

export interface HashtagHit {
  tag: string;
  videos: number;
}

export type ConversationBox = 'chats' | 'requests';

export interface DirectMessage {
  id: number;
  senderId: number;
  body: string;
  audioUrl?: string | null;
  transcript?: string | null;
  createdAt: string;
}

export interface DirectConversation {
  id: number;
  person: UserSummary;
  status: 'pending' | 'accepted' | 'declined';
  requestedByMe: boolean;
  updatedAt: string;
  lastMessage: DirectMessage | null;
  unreadCount: number;
}

export interface ConversationThread extends Page<DirectMessage> {
  conversation: DirectConversation;
}

export interface ConversationUnread {
  messages: number;
  requests: number;
}
