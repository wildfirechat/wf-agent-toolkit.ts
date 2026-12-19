import crypto from 'crypto';
import https from 'https';
import http from 'http';
import { URL } from 'url';
import APIPath from './utils/apiPath.js';
import IMResult from './utils/imResult.js';
import { parseServerResponse } from './util/longUtil.js';
import { stringifyWithLongs } from './utils/longJson.js';
import {
    getContentTypeByFileName,
    parseUploadParams,
    executeUpload
} from './utils/uploadHelper.js';

/**
 * 机器人服务类
 * 
 * 提供机器人相关的功能，包括：
 * - 发送和回复消息
 * - 获取用户信息
 * - 群组管理
 * - 朋友圈管理
 * - 会议控制
 * - 回调管理
 */
class RobotService {
    /**
     * 创建机器人服务实例
     * @param {string} url - IM服务器地址
     * @param {string} robotId - 机器人ID
     * @param {string} robotSecret - 机器人密钥
     * @param {number} [timeout=15000] - 超时时间（毫秒）
     */
    constructor(url, robotId, robotSecret, timeout = 15000) {
        this.baseUrl = url;
        this.robotId = robotId;
        this.robotSecret = robotSecret;
        this.timeout = timeout;
    }

    /**
     * 获取机器人ID
     * @returns {string}
     */
    getRobotId() {
        return this.robotId;
    }

    /**
     * 获取机器人密钥
     * @returns {string}
     */
    getRobotSecret() {
        return this.robotSecret;
    }

    /**
     * 发送HTTP POST请求
     * @private
     * @param {string} path - 请求路径
     * @param {object} data - 请求数据
     * @returns {Promise<IMResult>}
     */
    async _httpPost(path, data) {
        // 使用专门的机器人HTTP工具，需要在httpUtils中扩展支持
        // 这里复用admin的http工具，但实际机器人API使用不同的认证方式

        const url = new URL(path, this.baseUrl);
        
        // 生成机器人签名
        const nonce = Math.floor(Math.random() * 100000) + 3;
        const timestamp = Date.now();
        const str = `${nonce}|${this.robotSecret}|${timestamp}`;
        const sign = crypto.createHash('sha1').update(str).digest('hex');

        const postData = data ? stringifyWithLongs(data) : '';

        const options = {
            method: 'POST',
            timeout: this.timeout,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Connection': 'Keep-Alive',
                'nonce': nonce.toString(),
                'timestamp': timestamp.toString(),
                'sign': sign,
                'rid': this.robotId,
                'Content-Length': Buffer.byteLength(postData)
            }
        };

        return new Promise((resolve, reject) => {
            const client = url.protocol === 'https:' ? https : http;
            
            const req = client.request(url, options, (res) => {
                let responseData = '';
                res.on('data', chunk => responseData += chunk);
                res.on('end', () => {
                    try {
                        // 处理空响应
                        if (!responseData || responseData.trim() === '') {
                            if (res.statusCode >= 200 && res.statusCode < 300) {
                                resolve(new IMResult(0, 'success', null));
                            } else {
                                reject(new Error(`HTTP请求失败，状态码: ${res.statusCode}`));
                            }
                            return;
                        }
                        const result = parseServerResponse(responseData);
                        resolve(new IMResult(result.code, result.msg, result.result));
                    } catch (error) {
                        reject(new Error(`JSON解析失败: ${error.message}, 响应内容: ${responseData.substring(0, 200)}`));
                    }
                });
            });

            req.on('error', (error) => {
                reject(new Error(`HTTP请求异常: ${error.message}`));
            });

            req.on('timeout', () => {
                req.destroy();
                reject(new Error('HTTP请求超时'));
            });

            if (postData) {
                req.write(postData);
            }
            req.end();
        });
    }

    // ========== 消息相关 ==========

    /**
     * 发送消息
     * @param {string} sender - 发送者用户ID
     * @param {object} conversation - 会话信息
     * @param {object} payload - 消息内容
     * @returns {Promise<IMResult>}
     */
    async sendMessage(sender, conversation, payload) {
        return this.sendMessageWithOptions(sender, conversation, payload, null);
    }

    /**
     * 发送消息（可指定接收用户）
     * @param {string} sender - 发送者用户ID
     * @param {object} conversation - 会话信息
     * @param {object} payload - 消息内容
     * @param {string[]} [toUsers] - 接收用户ID列表
     * @returns {Promise<IMResult>}
     */
    async sendMessageWithOptions(sender, conversation, payload, toUsers) {
        const messageData = {
            sender: sender,
            conv: conversation,
            toUsers: toUsers,
            payload: payload
        };
        return this._httpPost(APIPath.Robot_Message_Send, messageData);
    }

    /**
     * 回复消息
     * @param {number|string} messageUid - 消息UID
     * @param {object} payload - 消息内容
     * @param {boolean} [only2Sender=false] - 是否只回复给发送者
     * @returns {Promise<IMResult>}
     */
    async replyMessage(messageUid, payload, only2Sender = false) {
        const messageData = {
            messageUid: messageUid,
            only2Sender: only2Sender,
            payload: payload
        };
        return this._httpPost(APIPath.Robot_Message_Reply, messageData);
    }

    /**
     * 撤回消息
     * @param {number|string} messageUid - 消息UID
     * @returns {Promise<IMResult>}
     */
    async recallMessage(messageUid) {
        const messageData = {
            messageUid: messageUid
        };
        return this._httpPost(APIPath.Robot_Message_Recall, messageData);
    }

    /**
     * 更新消息
     * @param {number|string} messageUid - 消息UID
     * @param {object} payload - 消息内容
     * @param {boolean} [distribute=true] - 是否分发给在线用户
     * @returns {Promise<IMResult>}
     */
    async updateMessage(messageUid, payload, distribute = true) {
        const updateMessageContentData = {
            messageUid: messageUid,
            payload: payload,
            updateTimestamp: 0,
            distribute: distribute ? 1 : 0
        };
        return this._httpPost(APIPath.Robot_Message_Update, updateMessageContentData);
    }

    /**
     * 获取单条消息，只能是机器人参与会话中的消息
     * @param {number|string} messageUid - 消息UID
     * @returns {Promise<IMResult>}
     */
    async getMessage(messageUid) {
        return this._httpPost(APIPath.Robot_Get_Message, {messageUid: messageUid});
    }

    /**
     * 按用户和会话分页获取消息（仅专业版支持）
     * @param {string} userId - 当前机器人ID或者机器人owner的用户ID
     * @param {object} conversation - 会话信息 {type, target, line}
     * @param {number[]} [contentTypes] - 消息内容类型列表，null或空数组表示不过滤
     * @param {number|string} beforeUid - 分页游标消息UID；向前翻页且为0时从最新消息开始
     * @param {number} count - 每页消息数量，最大1000
     * @param {boolean} newMsg - 是否获取游标之后的消息，false表示获取游标之前的消息
     * @returns {Promise<IMResult>}
     */
    async getMessages(userId, conversation, contentTypes, beforeUid, count, newMsg) {
        const input = {
            userId: userId,
            conversation: conversation,
            contentTypes: contentTypes,
            beforeUid: beforeUid,
            count: count,
            newMsg: newMsg
        };
        return this._httpPost(APIPath.Robot_Get_Messages, input);
    }

    // ========== 用户相关 ==========

    /**
     * 获取用户信息
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async getUserInfo(userId) {
        const getUserInfo = {
            userId: userId
        };
        return this._httpPost(APIPath.Robot_User_Info, getUserInfo);
    }

    /**
     * 通过手机号获取用户信息
     * @param {string} phone - 手机号
     * @returns {Promise<IMResult>}
     */
    async getUserInfoByMobile(phone) {
        const getUserInfo = {
            mobile: phone
        };
        return this._httpPost(APIPath.Robot_User_Info, getUserInfo);
    }

    /**
     * 通过用户名获取用户信息
     * @param {string} userName - 用户名
     * @returns {Promise<IMResult>}
     */
    async getUserInfoByName(userName) {
        const getUserInfo = {
            name: userName
        };
        return this._httpPost(APIPath.Robot_User_Info, getUserInfo);
    }

    /**
     * 获取机器人 owner 的好友列表
     * @returns {Promise<IMResult>}
     */
    async getOwnerFriendList() {
        return this._httpPost(APIPath.Robot_Friend_Get_List, null);
    }

    /**
     * 根据昵称搜索用户
     * @param {string} keyword - 搜索关键词
     * @returns {Promise<IMResult>}
     */
    async searchUserByDisplayName(keyword) {
        const req = {
            keyword: keyword,
            searchType:100
        };
        return this._httpPost(APIPath.Robot_Search_User, req);
    }

    /**
     * 获取指定用户拥有的机器人列表
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async getUserRobots(userId) {
        const input = {
            userId: userId
        };
        return this._httpPost(APIPath.Robot_Get_User_Robots, input);
    }

    /**
     * 设置回调地址
     * @param {string} url - 回调地址
     * @returns {Promise<IMResult>}
     */
    async setCallback(url) {
        const pojo = {
            url: url
        };
        return this._httpPost(APIPath.Robot_Set_Callback, pojo);
    }

    /**
     * 获取回调地址
     * @returns {Promise<IMResult>}
     */
    async getCallback() {
        return this._httpPost(APIPath.Robot_Get_Callback, null);
    }

    /**
     * 删除回调地址
     * @returns {Promise<IMResult>}
     */
    async deleteCallback() {
        return this._httpPost(APIPath.Robot_Delete_Callback, null);
    }

    /**
     * 获取机器人资料
     * @returns {Promise<IMResult>}
     */
    async getProfile() {
        return this._httpPost(APIPath.Robot_Get_Profile, null);
    }

    /**
     * 更新机器人资料
     * @param {number} type - 资料类型（MyInfoType）
     * @param {string} value - 资料值
     * @returns {Promise<IMResult>}
     */
    async updateProfile(type, value) {
        const pojo = {
            first: type,
            second: value
        };
        return this._httpPost(APIPath.Robot_Update_Profile, pojo);
    }

    /**
     * 通过应用授权码获取用户信息
     * @param {string} authCode - 应用授权码
     * @returns {Promise<IMResult>}
     */
    async applicationGetUserInfo(authCode) {
        const input = {
            authCode: authCode
        };
        return this._httpPost(APIPath.Robot_Application_Get_UserInfo, input);
    }

    /**
     * 获取应用签名
     * @returns {object}
     */
    getApplicationSignature() {
        const nonce = Math.floor(Math.random() * 100000) + 3;
        const timestamp = Math.floor(Date.now() / 1000);
        const str = `${nonce}|${this.robotId}|${timestamp}|${this.robotSecret}`;
        const sign = crypto.createHash('sha1').update(str).digest('hex');

        return {
            appId: this.robotId,
            appType: 2, // ApplicationType_Robot
            timestamp: timestamp,
            nonceStr: nonce.toString(),
            signature: sign
        };
    }

    // ========== 群组相关 ==========

    /**
     * 创建群组
     * @param {object} groupInfo - 群组信息
     * @param {object[]} [members] - 成员列表
     * @param {string} [memberExtra] - 成员额外信息
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async createGroup(groupInfo, members = [], memberExtra = null, toLines = null, notifyMessage = null) {
        const pojoGroup = {
            group_info: groupInfo,
            members: members
        };
        const createGroup = {
            group: pojoGroup,
            member_extra: memberExtra || "",
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Create_Group, createGroup);
    }

    /**
     * 获取群组信息
     * @param {string} groupId - 群组ID
     * @returns {Promise<IMResult>}
     */
    async getGroupInfo(groupId) {
        const input = {
            groupId: groupId
        };
        return this._httpPost(APIPath.Robot_Group_Get_Info, input);
    }

    /**
     * 解散群组
     * @param {string} groupId - 群组ID
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async dismissGroup(groupId, toLines = null, notifyMessage = null) {
        const dismissGroup = {
            group_id: groupId,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Dismiss, dismissGroup);
    }

    /**
     * 转让群组
     * @param {string} groupId - 群组ID
     * @param {string} newOwner - 新群主ID
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async transferGroup(groupId, newOwner, toLines = null, notifyMessage = null) {
        const transferGroup = {
            group_id: groupId,
            new_owner: newOwner,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Transfer, transferGroup);
    }

    /**
     * 修改群组信息
     * @param {string} groupId - 群组ID
     * @param {number} type - 修改类型
     * @param {string} value - 新值
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async modifyGroupInfo(groupId, type, value, toLines = null, notifyMessage = null) {
        const modifyGroupInfo = {
            group_id: groupId,
            to_lines: toLines,
            type: type,
            value: value,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Modify_Info, modifyGroupInfo);
    }

    /**
     * 获取群组成员列表
     * @param {string} groupId - 群组ID
     * @returns {Promise<IMResult>}
     */
    async getGroupMembers(groupId) {
        const input = {
            groupId: groupId
        };
        return this._httpPost(APIPath.Robot_Group_Member_List, input);
    }

    /**
     * 获取群组成员信息
     * @param {string} groupId - 群组ID
     * @param {string} memberId - 成员ID
     * @returns {Promise<IMResult>}
     */
    async getGroupMember(groupId, memberId) {
        const input = {
            groupId: groupId,
            memberId: memberId
        };
        return this._httpPost(APIPath.Robot_Group_Member_Get, input);
    }

    /**
     * 添加群组成员
     * @param {string} groupId - 群组ID
     * @param {object[]} groupMembers - 成员列表
     * @param {string} [memberExtra] - 成员额外信息
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async addGroupMembers(groupId, groupMembers, memberExtra = null, toLines = null, notifyMessage = null) {
        const addGroupMember = {
            group_id: groupId,
            members: groupMembers,
            memberExtra: memberExtra,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Member_Add, addGroupMember);
    }

    /**
     * 设置群组管理员
     * @param {string} groupId - 群组ID
     * @param {string[]} groupMemberIds - 成员ID列表
     * @param {boolean} isManager - 是否为管理员
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async setGroupManager(groupId, groupMemberIds, isManager, toLines = null, notifyMessage = null) {
        const addGroupMember = {
            group_id: groupId,
            members: groupMemberIds,
            is_manager: isManager,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Set_Manager, addGroupMember);
    }

    /**
     * 禁言群组成员
     * @param {string} groupId - 群组ID
     * @param {string[]} groupMemberIds - 成员ID列表
     * @param {boolean} isMute - 是否禁言
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async muteGroupMember(groupId, groupMemberIds, isMute, toLines = null, notifyMessage = null) {
        const addGroupMember = {
            group_id: groupId,
            members: groupMemberIds,
            is_manager: isMute,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Mute_Member, addGroupMember);
    }

    /**
     * 允许群组成员发言
     * @param {string} groupId - 群组ID
     * @param {string[]} groupMemberIds - 成员ID列表
     * @param {boolean} isAllow - 是否允许
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async allowGroupMember(groupId, groupMemberIds, isAllow, toLines = null, notifyMessage = null) {
        const addGroupMember = {
            group_id: groupId,
            members: groupMemberIds,
            is_manager: isAllow,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Allow_Member, addGroupMember);
    }

    /**
     * 踢出群组成员
     * @param {string} groupId - 群组ID
     * @param {string[]} groupMemberIds - 成员ID列表
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async kickoffGroupMembers(groupId, groupMemberIds, toLines = null, notifyMessage = null) {
        const kickoffGroupMember = {
            group_id: groupId,
            members: groupMemberIds,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Member_Kickoff, kickoffGroupMember);
    }

    /**
     * 退出群组
     * @param {string} groupId - 群组ID
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async quitGroup(groupId, toLines = null, notifyMessage = null) {
        const quitGroup = {
            group_id: groupId,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Member_Quit, quitGroup);
    }

    /**
     * 设置群组成员别名
     * @param {string} groupId - 群组ID
     * @param {string} memberId - 成员ID
     * @param {string} alias - 别名
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async setGroupMemberAlias(groupId, memberId, alias, toLines = null, notifyMessage = null) {
        const input = {
            group_id: groupId,
            memberId: memberId,
            alias: alias,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Set_Member_Alias, input);
    }

    /**
     * 设置群组成员额外信息
     * @param {string} groupId - 群组ID
     * @param {string} memberId - 成员ID
     * @param {string} extra - 额外信息
     * @param {number[]} [toLines] - 线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    async setGroupMemberExtra(groupId, memberId, extra, toLines = null, notifyMessage = null) {
        const input = {
            group_id: groupId,
            memberId: memberId,
            extra: extra,
            to_lines: toLines,
            notify_message: notifyMessage
        };
        return this._httpPost(APIPath.Robot_Group_Set_Member_Extra, input);
    }

    // ========== 会议相关 ==========

    /**
     * 发送会议请求
     * @param {string} robotId - 机器人ID
     * @param {string} clientId - 客户端ID
     * @param {string} request - 请求类型
     * @param {number} sessionId - 会话ID
     * @param {string} roomId - 房间ID
     * @param {string} data - 请求数据
     * @param {boolean} [advance=false] - 是否高级模式
     * @returns {Promise<IMResult>}
     */
    async sendConferenceRequest(robotId, clientId, request, sessionId, roomId, data, advance = false) {
        const input = {
            robotId: robotId,
            clientId: clientId,
            request: request,
            sessionId: sessionId,
            roomId: roomId,
            data: data,
            advance: advance
        };
        return this._httpPost(APIPath.Robot_Conference_Request, input);
    }

    /**
     * 获取预签名上传地址
     * @param {string} fileName - 文件名
     * @param {number} mediaType - 媒体类型，参考 MessageContentMediaType
     * @param {string} contentType - 文件Content-Type，例如 "image/jpeg", "application/octet-stream" 等
     * @returns {Promise<IMResult>} 包含预签名上传地址的结果
     */
    async getPresignedUploadUrl(fileName, mediaType, contentType) {
        const requestPojo = {
            fileName: fileName,
            mediaType: mediaType,
            contentType: contentType
        };
        return this._httpPost(APIPath.Robot_Get_Presigned_Upload_Url, requestPojo);
    }

    /**
     * 上传文件
     * 流程：先调用getPresignedUploadUrl获取预签名上传地址，然后直接上传文件。
     * 上传成功后返回文件的下载地址等信息。
     * 
     * @param {string|Buffer} filePathOrFileBuffer - 文件路径（字符串）或文件内容（Buffer）
     * @param {number} [mediaType=4] - 媒体类型，参考 MessageContentMediaType，默认为 FILE(4)
     * @param {string} [contentType] - 文件Content-Type，例如 "image/jpeg", "application/octet-stream" 等；
     *                                  如果为null或空，则根据文件名自动识别
     * @returns {Promise<IMResult>} 上传结果，包含下载地址
     * 
     * @example
     * // 方式1: 传入文件路径（最简单）
     * const result = await robotService.uploadFile('/path/to/image.png');
     * 
     * // 方式2: 传入文件路径并指定媒体类型
     * const result = await robotService.uploadFile('/path/to/image.png', MessageContentMediaType.Image);
     * 
     * // 方式3: 传入文件路径、媒体类型和Content-Type
     * const result = await robotService.uploadFile('/path/to/file.pdf', MessageContentMediaType.File, 'application/pdf');
     * 
     * // 方式4: 传入Buffer（适用于内存中生成的内容）
     * const buffer = Buffer.from('Hello World');
     * const result = await robotService.uploadFile(buffer, MessageContentMediaType.File, 'text/plain');
     * 
     * // 方式5: 传入Buffer并指定文件名（通过options）
     * const buffer = fs.readFileSync('/path/to/file.png');
     * const result = await robotService.uploadFile(buffer, MessageContentMediaType.Image);
     */
    async uploadFile(filePathOrFileBuffer, mediaType = 4, contentType) {
        // 解析参数获取文件名和文件内容
        const { fileName, fileBuffer } = parseUploadParams(filePathOrFileBuffer);

        if (!fileBuffer || fileBuffer.length === 0) {
            throw new Error('文件内容不能为空');
        }

        // 如果未指定Content-Type，根据文件名自动获取
        if (!contentType) {
            contentType = getContentTypeByFileName(fileName);
        }

        // 1. 获取预签名上传地址
        const presignedResult = await this.getPresignedUploadUrl(fileName, mediaType, contentType);

        if (!presignedResult.isSuccess()) {
            return presignedResult;
        }

        const presignedUrl = presignedResult.getResult();
        if (!presignedUrl || !presignedUrl.uploadUrl) {
            throw new Error('预签名上传地址为空');
        }

        // 2. 执行上传
        return executeUpload(presignedUrl, fileBuffer, fileName, contentType);
    }

    // ========== 用户相关（补充方法） ==========

    /**
     * 根据邮箱获取用户信息列表
     * @param {string} email - 邮箱地址
     * @returns {Promise<IMResult>}
     */
    async getUserInfoByEmail(email) {
        return this._httpPost(APIPath.Robot_User_Get_Email_Info, email);
    }

    /**
     * 批量获取用户信息
     * @param {string[]} userIds - 用户ID列表
     * @returns {Promise<IMResult>}
     */
    async getBatchUsers(userIds) {
        const input = {
            list: userIds
        };
        return this._httpPost(APIPath.Robot_User_Batch_Get_Infos, input);
    }

    // ========== 会话相关 ==========

    /**
     * 设置会话级别用户设置，支持单聊和群聊。
     * 会话内所有用户（机器人除外）都会收到scope为31，key为convType-line-target_type的用户设置变更。
     * @param {object} conversation - 会话信息 {type, target, line}
     * @param {number} type - 设置类型
     * @param {string} value - 设置值
     * @returns {Promise<IMResult>}
     */
    async updateConversationUserSetting(conversation, type, value) {
        const input = {
            conversation: conversation,
            type: type,
            value: value
        };
        return this._httpPost(APIPath.Robot_Conversation_Set_User_Setting, input);
    }

    /**
     * 设置当前公众号是否在线。如果在线的话，需要周期性的报告在线，不大于10分钟。
     * @param {number} platform - 平台类型
     * @param {boolean} isOnline - 是否在线
     * @returns {Promise<IMResult>}
     */
    async setOnline(platform, isOnline) {
        const pojo = {
            first: platform,
            second: isOnline ? 1 : 0
        };
        return this._httpPost(APIPath.Robot_Set_Online, pojo);
    }

    // ========== 朋友圈相关 ==========

    /**
     * 发布朋友圈动态
     * @param {number} type - 内容类型，参考 MomentsContentType
     * @param {string} text - 文本内容
     * @param {object[]} [medias] - 媒体列表 [{m: 媒体URL, t: 缩略图URL, w: 宽度, h: 高度}]
     * @param {string[]} [toUsers] - 可见用户列表
     * @param {string[]} [excludeUsers] - 不可见用户列表
     * @param {string[]} [mentionedUsers] - 提及用户列表
     * @param {string} [extra] - 扩展信息
     * @returns {Promise<IMResult>}
     */
    async postMomentsFeed(type, text, medias = null, toUsers = null, excludeUsers = null, mentionedUsers = null, extra = null) {
        const feedPojo = {
            type: type,
            text: text,
            medias: medias,
            to: toUsers,
            ex: excludeUsers,
            mu: mentionedUsers,
            extra: extra
        };
        return this._httpPost(APIPath.Robot_Moments_Post_Feed, feedPojo);
    }

    /**
     * 更新朋友圈动态
     * @param {number} feedId - 动态ID
     * @param {number} type - 内容类型，参考 MomentsContentType
     * @param {string} text - 文本内容
     * @param {object[]} [medias] - 媒体列表
     * @param {string[]} [toUsers] - 可见用户列表
     * @param {string[]} [excludeUsers] - 不可见用户列表
     * @param {string[]} [mentionedUsers] - 提及用户列表
     * @param {string} [extra] - 扩展信息
     * @returns {Promise<IMResult>}
     */
    async updateMomentsFeed(feedId, type, text, medias = null, toUsers = null, excludeUsers = null, mentionedUsers = null, extra = null) {
        const feedPojo = {
            feedId: feedId,
            type: type,
            text: text,
            medias: medias,
            to: toUsers,
            ex: excludeUsers,
            mu: mentionedUsers,
            extra: extra
        };
        return this._httpPost(APIPath.Robot_Moments_Update_Feed, feedPojo);
    }

    /**
     * 获取朋友圈动态列表
     * @param {number} feedId - 起始动态ID
     * @param {number} count - 获取数量
     * @param {string} [user] - 指定用户ID，为空表示获取所有
     * @returns {Promise<IMResult>}
     */
    async getMomentsFeeds(feedId, count, user = null) {
        const requestPojo = {
            feedId: feedId,
            count: count,
            user: user
        };
        return this._httpPost(APIPath.Robot_Moments_Pull_Feeds, requestPojo);
    }

    /**
     * 获取单条朋友圈动态
     * @param {number} feedId - 动态ID
     * @returns {Promise<IMResult>}
     */
    async getMomentsFeed(feedId) {
        const requestPojo = {
            feedId: feedId
        };
        return this._httpPost(APIPath.Robot_Moments_Fetch_Feed, requestPojo);
    }

    /**
     * 删除朋友圈动态
     * @param {number} feedId - 动态ID
     * @returns {Promise<IMResult>}
     */
    async deleteMomentsFeed(feedId) {
        const requestPojo = {
            id: feedId
        };
        return this._httpPost(APIPath.Robot_Moments_Recall_Feed, requestPojo);
    }

    /**
     * 发布朋友圈评论
     * @param {number} feedId - 动态ID
     * @param {number} replyId - 回复的评论ID
     * @param {number} type - 评论类型，参考 MomentsCommentType
     * @param {string} text - 评论内容
     * @param {string} [replyTo] - 回复目标用户ID
     * @param {string} [extra] - 扩展信息
     * @returns {Promise<IMResult>}
     */
    async postMomentsComment(feedId, replyId, type, text, replyTo = null, extra = null) {
        const commentPojo = {
            type: type,
            text: text,
            replyId: replyId,
            feedId: feedId,
            replyTo: replyTo,
            extra: extra
        };
        return this._httpPost(APIPath.Robot_Moments_Post_Comment, commentPojo);
    }

    /**
     * 删除朋友圈评论
     * @param {number} feedId - 动态ID
     * @param {number} commentId - 评论ID
     * @returns {Promise<IMResult>}
     */
    async deleteMomentsComment(feedId, commentId) {
        const requestPojo = {
            id: commentId,
            id2: feedId
        };
        return this._httpPost(APIPath.Robot_Moments_Recall_Comment, requestPojo);
    }

    /**
     * 获取用户朋友圈资料
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async getUserMomentsProfile(userId) {
        const requestPojo = {
            u: userId
        };
        return this._httpPost(APIPath.Robot_Moments_Fetch_Profiles, requestPojo);
    }

    /**
     * 更新朋友圈背景图
     * @param {string} url - 背景图URL
     * @returns {Promise<IMResult>}
     */
    async updateMomentsBackgroundUrl(url) {
        const requestPojo = {
            t: 0,
            v: url
        };
        return this._httpPost(APIPath.Robot_Moments_Update_Profiles_Value, requestPojo);
    }

    /**
     * 更新朋友圈陌生人可见数量
     * @param {number} count - 可见数量
     * @returns {Promise<IMResult>}
     */
    async updateMomentsStrangerVisibleCount(count) {
        const requestPojo = {
            t: 1,
            i: count
        };
        return this._httpPost(APIPath.Robot_Moments_Update_Profiles_Value, requestPojo);
    }

    /**
     * 更新朋友圈可见范围
     * @param {number} scope - 可见范围，参考 MomentsVisibleScope
     * @returns {Promise<IMResult>}
     */
    async updateMomentsVisibleScope(scope) {
        const requestPojo = {
            t: 2,
            i: scope
        };
        return this._httpPost(APIPath.Robot_Moments_Update_Profiles_Value, requestPojo);
    }

    /**
     * 更新朋友圈黑名单
     * @param {string[]} addList - 要添加的用户ID列表
     * @param {string[]} removeList - 要移除的用户ID列表
     * @returns {Promise<IMResult>}
     */
    async updateMomentsBlackList(addList, removeList) {
        const requestPojo = {
            b: false,
            al: addList,
            rl: removeList
        };
        return this._httpPost(APIPath.Robot_Moments_Update_Profiles_List_Value, requestPojo);
    }

    /**
     * 更新朋友圈屏蔽列表
     * @param {string[]} addList - 要添加的用户ID列表
     * @param {string[]} removeList - 要移除的用户ID列表
     * @returns {Promise<IMResult>}
     */
    async updateMomentsBlockList(addList, removeList) {
        const requestPojo = {
            b: true,
            al: addList,
            rl: removeList
        };
        return this._httpPost(APIPath.Robot_Moments_Update_Profiles_List_Value, requestPojo);
    }
}

export default RobotService;
