import { prepareProfile } from '../../lib/line/profile-launch';
import liff from './read-sdk';

if (!window.__rf1216ProfileBoot) window.__rf1216ProfileBoot = prepareProfile(liff);
