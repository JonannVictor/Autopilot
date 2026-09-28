export type BrandContext={companyName:string;segment:string;city:string;description:string;services:string[];audience:string;objective:string;tone:string;colors:string[]};
export type Strategy={objective:string;pillars:{name:string;percentage:number}[];formats:{post:number;story:number;reel:number};weeklyFrequency:{posts:number;stories:number;reels:number}};
export type GeneratedContent={type:'post'|'story'|'reel';title:string;caption:string;cta:string;visualBrief:string;reason:string};
