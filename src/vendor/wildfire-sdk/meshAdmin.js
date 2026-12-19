import APIPath from './utils/apiPath.js';
import httpUtils from './utils/httpUtils.js';

/**
 * Mesh服务管理类
 * 
 * 提供Mesh网络（多域互联）服务管理相关的功能，包括：
 * - 域管理（创建、删除、查询、列表、Ping）
 * - 跨域用户搜索、批量获取用户信息
 * - 跨域好友管理
 * - 跨域消息发送/发布/撤回/更新
 * - 跨域群组管理（同步、创建成员、解散、退出等）
 * - 跨域加群申请
 * - 会议控制
 */
class MeshAdmin {
    // ========== 域管理 ==========

    /**
     * 创建域
     * @param {object} domainInfo - 域信息 {domainId, name, secret, owner, expireTime}
     * @returns {Promise<IMResult>}
     */
    static async createDomain(domainInfo) {
        return httpUtils.httpJsonPost(APIPath.Create_Domain, domainInfo);
    }

    /**
     * 获取域信息
     * @param {string} domainId - 域ID
     * @returns {Promise<IMResult>}
     */
    static async getDomain(domainId) {
        const input = {
            value: domainId
        };
        return httpUtils.httpJsonPost(APIPath.Get_Domain, input);
    }

    /**
     * 删除域
     * @param {string} domainId - 域ID
     * @returns {Promise<IMResult>}
     */
    static async deleteDomain(domainId) {
        const input = {
            value: domainId
        };
        return httpUtils.httpJsonPost(APIPath.Destroy_Domain, input);
    }

    /**
     * 获取所有域列表
     * @returns {Promise<IMResult>}
     */
    static async getAllDomain() {
        return httpUtils.httpJsonPost(APIPath.List_Domain, null);
    }

    /**
     * Ping域
     * @param {string} domainId - 域ID
     * @returns {Promise<IMResult>}
     */
    static async pingDomain(domainId) {
        const input = {
            domainId: domainId
        };
        return httpUtils.httpJsonPost(APIPath.Ping_Domain, input);
    }

    // ========== 用户相关 ==========

    /**
     * 批量获取用户信息
     * @param {string[]} userIds - 用户ID列表
     * @returns {Promise<IMResult>}
     */
    static async getBatchUserInfos(userIds) {
        const input = {
            list: userIds
        };
        return httpUtils.httpJsonPost(APIPath.User_Batch_Get_Infos, input);
    }

    /**
     * 搜索用户
     * @param {string} keyword - 搜索关键词
     * @param {number} searchType - 搜索类型
     * @param {number} userType - 用户类型
     * @param {number} page - 页码
     * @returns {Promise<IMResult>}
     */
    static async searchUser(keyword, searchType, userType, page) {
        const req = {
            keyword: keyword,
            searchType: searchType,
            userType: userType,
            page: page
        };
        return httpUtils.httpJsonPost(APIPath.Search_User, req);
    }

    // ========== 好友相关 ==========

    /**
     * 发送跨域好友请求
     * @param {string} userId - 用户ID
     * @param {string} targetId - 目标用户ID
     * @param {string} reason - 申请理由
     * @returns {Promise<IMResult>}
     */
    static async sendFriendRequest(userId, targetId, reason) {
        const input = {
            userId: userId,
            friendUid: targetId,
            reason: reason,
            force: false
        };
        return httpUtils.httpJsonPost(APIPath.Friend_Send_Request, input);
    }

    /**
     * 处理跨域好友请求
     * @param {string} userId - 用户ID
     * @param {string} targetId - 目标用户ID
     * @param {number} status - 状态
     * @returns {Promise<IMResult>}
     */
    static async handleFriendRequest(userId, targetId, status) {
        const input = {
            userId: userId,
            friendUid: targetId,
            status: status
        };
        return httpUtils.httpJsonPost(APIPath.Handle_Friend_Send_Request, input);
    }

    // ========== 消息相关 ==========

    /**
     * 发送跨域消息
     * @param {string} sender - 发送者用户ID
     * @param {object} conversation - 会话信息 {type, target, line}
     * @param {object} payload - 消息内容
     * @param {string[]} toUsers - 接收用户ID列表
     * @returns {Promise<IMResult>}
     */
    static async sendMessage(sender, conversation, payload, toUsers) {
        const messageData = {
            sender: sender,
            conv: conversation,
            payload: payload,
            toUsers: toUsers,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Msg_Send, messageData);
    }

    /**
     * 发布跨域消息
     * @param {object} messageData - 消息数据 {sender, conv, payload, toUsers}
     * @param {string[]} receivers - 接收者ID列表
     * @param {number} messageId - 消息ID
     * @returns {Promise<IMResult>}
     */
    static async publishMessage(messageData, receivers, messageId) {
        const req = {
            messageData: messageData,
            receivers: receivers,
            messageId: messageId
        };
        return httpUtils.httpJsonPost(APIPath.Msg_Publish, req);
    }

    /**
     * 撤回跨域消息
     * @param {string} operator - 操作者用户ID
     * @param {number} messageId - 消息ID
     * @returns {Promise<IMResult>}
     */
    static async recallMessage(operator, messageId) {
        const req = {
            operator: operator,
            messageUid: messageId,
            userRecall: true
        };
        return httpUtils.httpJsonPost(APIPath.Msg_Recall, req);
    }

    /**
     * 更新跨域消息内容
     * @param {string} operator - 操作者用户ID
     * @param {number} messageUid - 消息UID
     * @param {object} payload - 新的消息内容
     * @param {boolean} distribute - 是否分发
     * @returns {Promise<IMResult>}
     */
    static async updateMessageContent(operator, messageUid, payload, distribute) {
        const updateMessageContentData = {
            operator: operator,
            messageUid: messageUid,
            payload: payload,
            distribute: distribute ? 1 : 0,
            updateTimestamp: 0,
            meshLocal: 1
        };
        return httpUtils.httpJsonPost(APIPath.Msg_Update, updateMessageContentData);
    }

    // ========== 群组相关 ==========

    /**
     * 同步跨域群组
     * @param {object} groupInfo - 群组信息 {target_id, name, portrait, owner, type, extra, ...}
     * @param {object[]} members - 成员列表 [{member_id, alias, type, extra}, ...]
     * @returns {Promise<IMResult>}
     */
    static async syncGroup(groupInfo, members) {
        const pojoGroup = {
            group_info: groupInfo,
            members: members
        };
        return httpUtils.httpJsonPost(APIPath.Sync_Group, pojoGroup);
    }

    /**
     * 获取跨域群组信息
     * @param {string} groupId - 群组ID
     * @returns {Promise<IMResult>}
     */
    static async getGroupInfo(groupId) {
        const input = {
            groupId: groupId
        };
        return httpUtils.httpJsonPost(APIPath.Group_Get_Info, input);
    }

    /**
     * 获取跨域群组成员列表
     * @param {string} groupId - 群组ID
     * @returns {Promise<IMResult>}
     */
    static async getGroupMembers(groupId) {
        const input = {
            groupId: groupId
        };
        return httpUtils.httpJsonPost(APIPath.Group_Member_List, input);
    }

    /**
     * 添加跨域群组成员
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {object[]} groupMembers - 成员列表
     * @param {number[]} [toLines] - 消息同步到的线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    static async addGroupMembers(operator, groupId, groupMembers, toLines = null, notifyMessage = null) {
        const addGroupMember = {
            group_id: groupId,
            members: groupMembers,
            operator: operator,
            to_lines: toLines,
            notify_message: notifyMessage,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Group_Member_Add, addGroupMember);
    }

    /**
     * 添加跨域加群申请
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {string[]} userIds - 用户ID列表
     * @param {string} reason - 理由
     * @param {string} extra - 额外信息
     * @returns {Promise<IMResult>}
     */
    static async addJoinGroupRequest(operator, groupId, userIds, reason, extra) {
        const addGroupRequest = {
            operator: operator,
            group_id: groupId,
            userIds: userIds,
            reason: reason,
            extra: extra
        };
        return httpUtils.httpJsonPost(APIPath.Group_Join_Request_Add, addGroupRequest);
    }

    /**
     * 批量获取跨域群组信息
     * @param {string[]} groupIds - 群组ID列表
     * @returns {Promise<IMResult>}
     */
    static async batchGroupInfos(groupIds) {
        return httpUtils.httpJsonPost(APIPath.Group_Batch_Info, groupIds);
    }

    /**
     * 退出跨域群组
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {number[]} [toLines] - 消息同步到的线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    static async quitGroup(operator, groupId, toLines = null, notifyMessage = null) {
        const quitGroup = {
            group_id: groupId,
            operator: operator,
            to_lines: toLines,
            notify_message: notifyMessage,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Group_Member_Quit, quitGroup);
    }

    /**
     * 解散跨域群组
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {number[]} [toLines] - 消息同步到的线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    static async dismissGroup(operator, groupId, toLines = null, notifyMessage = null) {
        const dismissGroup = {
            operator: operator,
            group_id: groupId,
            to_lines: toLines,
            notify_message: notifyMessage,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Group_Dismiss, dismissGroup);
    }

    /**
     * 踢出跨域群组成员
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {string[]} groupMemberIds - 成员用户ID列表
     * @param {number[]} [toLines] - 消息同步到的线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    static async kickoffGroupMembers(operator, groupId, groupMemberIds, toLines = null, notifyMessage = null) {
        const kickoffGroupMember = {
            group_id: groupId,
            members: groupMemberIds,
            operator: operator,
            to_lines: toLines,
            notify_message: notifyMessage,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Group_Member_Kickoff, kickoffGroupMember);
    }

    /**
     * 转让跨域群组
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {string} newOwner - 新群主用户ID
     * @param {number[]} [toLines] - 消息同步到的线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    static async transferGroup(operator, groupId, newOwner, toLines = null, notifyMessage = null) {
        const transferGroup = {
            group_id: groupId,
            new_owner: newOwner,
            operator: operator,
            to_lines: toLines,
            notify_message: notifyMessage,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Group_Transfer, transferGroup);
    }

    /**
     * 修改跨域群组信息
     * @param {string} operator - 操作者用户ID
     * @param {string} groupId - 群组ID
     * @param {number} type - 修改信息类型（ModifyGroupInfoType）
     * @param {string} value - 新值
     * @param {number[]} [toLines] - 消息同步到的线路列表
     * @param {object} [notifyMessage] - 通知消息
     * @returns {Promise<IMResult>}
     */
    static async modifyGroupInfo(operator, groupId, type, value, toLines = null, notifyMessage = null) {
        const modifyGroupInfo = {
            group_id: groupId,
            operator: operator,
            to_lines: toLines,
            type: type,
            value: value,
            notify_message: notifyMessage,
            isMeshMessage: true
        };
        return httpUtils.httpJsonPost(APIPath.Group_Modify_Info, modifyGroupInfo);
    }

    // ========== 会议相关 ==========

    /**
     * 用户会议请求
     * @param {string} clientId - 客户端ID
     * @param {string} fromUser - 发起用户ID
     * @param {string} request - 请求内容
     * @param {number} sessionId - 会话ID
     * @param {string} roomId - 房间ID
     * @param {string} data - 数据
     * @param {boolean} advanced - 是否高级模式
     * @returns {Promise<IMResult>}
     */
    static async userConferenceRequest(clientId, fromUser, request, sessionId, roomId, data, advanced) {
        const conferenceRequest = {
            clientID: clientId,
            fromUser: fromUser,
            request: request,
            sessionId: sessionId,
            roomId: roomId,
            data: data,
            advanced: advanced
        };
        return httpUtils.httpJsonPost(APIPath.Conference_User_Request, conferenceRequest);
    }

    /**
     * 用户会议事件
     * @param {string} data - 事件数据
     * @param {string} userId - 用户ID
     * @param {string} clientId - 客户端ID
     * @param {boolean} isRobot - 是否为机器人
     * @returns {Promise<IMResult>}
     */
    static async userConferenceEvent(data, userId, clientId, isRobot) {
        const event = {
            data: data,
            userId: userId,
            clientId: clientId,
            isRobot: isRobot
        };
        return httpUtils.httpJsonPost(APIPath.Conference_User_Event, event);
    }
}

export default MeshAdmin;
