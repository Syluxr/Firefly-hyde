// 设备数据配置文件

export interface Device {
	name: string;
	image: string;
	specs: string;
	description: string;
	link: string;
	price?: string;
}

// 设备类别类型，支持品牌和自定义类别
export type DeviceCategory = Record<string, Device[]> & {
	自定义?: Device[];
};

// TODO: 填入你自己的设备清单。当前为空，设备页会显示空状态。
//
// 添加示例：
// 数码: [
// 	{
// 		name: "设备名称",
// 		image: "/images/device/your-device.webp",  // 图片放到 public/images/device/
// 		specs: "颜色 / 内存 + 存储",
// 		description: "一句话描述",
// 		link: "https://example.com/product",
// 		price: "价格",
// 	},
// ],
export const devicesData: DeviceCategory = {
	数码: [],
	运动相机: [],
	路由器: [],
};
