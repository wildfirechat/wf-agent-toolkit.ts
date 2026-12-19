import crypto from 'crypto';
import https from 'https';
import http from 'http';
import { URL } from 'url';
import APIPath from './utils/apiPath.js';
import IMResult from './utils/imResult.js';
import { stringifyWithLongs } from './utils/longJson.js';

// ModifyChannelInfoType 中修改频道菜单的类型值
const Modify_Channel_Menu_Type = 1001;

/**
 * 频道服务类（仅专业版支持，社区版不支持）
 * 
 * 提供频道服务端相关的功能，包括：
 * - 获取用户信息
 * - 修改频道信息/菜单
 * - 发送、撤回、重新发布频道消息
 * - 用户订阅/取消订阅
 * - 订阅者列表查询
 */
class ChannelServiceApi {
    /**
     * 创建频道服务实例
     * @param {string} imUrl - IM服务器地址（公开地址）
     * @param {string} channelId - 频道ID
     * @param {string} secret - 频道密钥
     * @param {number} [timeout=15000] - 超时时间（毫秒）
     */
    constructor(imUrl, channelId, secret, timeout = 15000) {
        this.baseUrl = imUrl;
        this.channelId = channelId;
        this.secret = secret;
        this.timeout = timeout;
    }

    /**
     * 获取频道ID
     * @returns {string}
     */
    getChannelId() {
        return this.channelId;
    }

    /**
     * 发送HTTP POST请求（使用频道签名）
     * @private
     * @param {string} path - 请求路径
     * @param {object} data - 请求数据
     * @returns {Promise<IMResult>}
     */
    async _httpPost(path, data) {
        const url = new URL(path, this.baseUrl);

        // 生成频道签名
        const nonce = Math.floor(Math.random() * 1000000) + 1;
        const timestamp = Date.now();
        const str = `${nonce}|${this.secret}|${timestamp}`;
        const sign = crypto.createHash('sha1').update(str).digest('hex');

        const postData = data ? stringifyWithLongs(data) : '';

        const options = {
            method: 'POST',
            timeout: this.timeout,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'Connection': 'Keep-Alive',
                'cid': this.channelId,
                'nonce': nonce.toString(),
                'timestamp': timestamp.toString(),
                'sign': sign,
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
                        const result = JSON.parse(responseData);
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

    // ========== 用户相关 ==========

    /**
     * 根据用户ID获取用户信息
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async getUserInfo(userId) {
        const getUserInfo = {
            userId: userId
        };
        return this._httpPost(APIPath.Channel_User_Info, getUserInfo);
    }

    /**
     * 根据用户名获取用户信息
     * @param {string} userName - 用户名
     * @returns {Promise<IMResult>}
     */
    async getUserInfoByName(userName) {
        const getUserInfo = {
            name: userName
        };
        return this._httpPost(APIPath.Channel_User_Info, getUserInfo);
    }

    /**
     * 根据手机号获取用户信息
     * @param {string} mobile - 手机号
     * @returns {Promise<IMResult>}
     */
    async getUserInfoByMobile(mobile) {
        const getUserInfo = {
            mobile: mobile
        };
        return this._httpPost(APIPath.Channel_User_Info, getUserInfo);
    }

    // ========== 频道信息相关 ==========

    /**
     * 修改频道信息
     * @param {number} type - 修改类型，参考 ModifyChannelInfoType
     * @param {string} value - 修改的值
     * @returns {Promise<IMResult>}
     */
    async modifyChannelInfo(type, value) {
        const modifyChannelInfo = {
            type: type,
            value: value
        };
        return this._httpPost(APIPath.Channel_Update_Profile, modifyChannelInfo);
    }

    /**
     * 获取频道信息
     * @returns {Promise<IMResult>}
     */
    async getChannelInfo() {
        return this._httpPost(APIPath.Channel_Get_Profile, null);
    }

    /**
     * 修改频道菜单
     * @param {object[]} menus - 菜单列表
     * @returns {Promise<IMResult>}
     */
    async modifyChannelMenu(menus) {
        const menuStr = JSON.stringify(menus);
        return this.modifyChannelInfo(Modify_Channel_Menu_Type, menuStr);
    }

    // ========== 消息相关 ==========

    /**
     * 发送频道消息
     * @param {number} line - 线路
     * @param {string[]} targets - 目标用户ID列表
     * @param {object} payload - 消息内容
     * @returns {Promise<IMResult>}
     */
    async sendMessage(line, targets, payload) {
        const messageData = {
            line: line,
            targets: targets,
            payload: payload
        };
        return this._httpPost(APIPath.Channel_Message_Send, messageData);
    }

    /**
     * 撤回频道消息
     * @param {number} messageUid - 消息UID
     * @returns {Promise<IMResult>}
     */
    async recallMessage(messageUid) {
        const messageData = {
            messageUid: messageUid
        };
        return this._httpPost(APIPath.Channel_Msg_Recall, messageData);
    }

    /**
     * 重新发布频道消息
     * @param {number} messageUid - 消息UID
     * @param {string[]} targets - 目标用户ID列表
     * @returns {Promise<IMResult>}
     */
    async republishMessage(messageUid, targets) {
        const messageData = {
            messageId: messageUid,
            targets: targets
        };
        return this._httpPost(APIPath.Channel_Msg_Republish, messageData);
    }

    // ========== 订阅相关 ==========

    /**
     * 订阅频道
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async subscribe(userId) {
        const input = {
            target: userId,
            subscribe: 1
        };
        return this._httpPost(APIPath.Channel_Subscribe, input);
    }

    /**
     * 取消订阅频道
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async unsubscribe(userId) {
        const input = {
            target: userId,
            subscribe: 0
        };
        return this._httpPost(APIPath.Channel_Subscribe, input);
    }

    /**
     * 获取频道订阅者列表
     * @returns {Promise<IMResult>}
     */
    async getSubscriberList() {
        return this._httpPost(APIPath.Channel_Subscriber_List, null);
    }

    /**
     * 判断用户是否订阅了频道
     * @param {string} userId - 用户ID
     * @returns {Promise<IMResult>}
     */
    async isSubscriber(userId) {
        const input = {
            userId: userId
        };
        return this._httpPost(APIPath.Channel_Is_Subscriber, input);
    }

    // ========== 应用相关 ==========

    /**
     * 通过授权码获取应用用户信息
     * @param {string} authCode - 授权码
     * @returns {Promise<IMResult>}
     */
    async applicationGetUserInfo(authCode) {
        const input = {
            authCode: authCode
        };
        return this._httpPost(APIPath.Channel_Application_Get_UserInfo, input);
    }

    /**
     * 获取应用签名配置（用于客户端接入时的签名验证）
     * @returns {object}
     */
    getApplicationSignature() {
        const nonce = Math.floor(Math.random() * 100000) + 3;
        const timestamp = Math.floor(Date.now() / 1000);
        const str = `${nonce}|${this.channelId}|${timestamp}|${this.secret}`;
        const sign = crypto.createHash('sha1').update(str).digest('hex');

        return {
            appId: this.channelId,
            appType: 1, // ApplicationType_Channel
            timestamp: timestamp,
            nonceStr: nonce.toString(),
            signature: sign
        };
    }

    /**
     * 关闭服务，释放资源
     */
    close() {
        // Node.js http 请求无额外资源需要释放，保留此方法与Java SDK对齐
    }
}

export default ChannelServiceApi;
