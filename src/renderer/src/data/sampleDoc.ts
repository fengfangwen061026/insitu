import type { DocData, DocProfile, ParaPair, Sentence } from '@shared/types'

const profile: DocProfile = {
  title: '3D 高斯泼溅：实时辐射场渲染（3D Gaussian Splatting）',
  domain: '计算机图形学 · 三维重建',
  summary:
    '源自 SIGGRAPH 2023 经典论文（Kerbl 等），介绍如何用可微三维高斯表示、自适应密度控制与分块光栅化实现高质量实时新视角合成。',
  audience: '希望快速理解 3D Gaussian Splatting 核心原理的研究者与图形学工程师',
  style: '学术精读：术语统一、英中逐句对齐',
  keyTerms: [
    { en: '3D Gaussian', zh: '三维高斯', note: '以位置、协方差、不透明度与球谐颜色参数化的显式场景基元' },
    { en: 'radiance field', zh: '辐射场', note: '描述三维空间各点沿不同方向辐射光强的连续场景表示' },
    { en: 'novel-view synthesis', zh: '新视角合成', note: '基于已知多视角图像渲染未见相机视角图像的任务' },
    { en: 'splatting', zh: '泼溅', note: '将三维高斯椭球投影到二维像平面并按深度混合的光栅化过程' },
    { en: 'Structure-from-Motion (SfM)', zh: '运动恢复结构', note: '从多视角图像恢复相机位姿与稀疏三维点云的经典方法' },
    { en: 'covariance matrix', zh: '协方差矩阵', note: '刻画三维高斯椭球空间旋转与缩放形态的对称矩阵' },
    { en: 'spherical harmonics', zh: '球谐函数', note: '用于紧凑表达视角相关外观与光照变化的正交基函数' },
    { en: 'adaptive density control', zh: '自适应密度控制', note: '训练中按梯度克隆、分裂或剪枝三维高斯的机制' },
    { en: 'tile-based rasterizer', zh: '分块光栅化器', note: '按屏幕图块并行排序与混合高斯的 GPU 可微渲染管线' },
    { en: 'alpha blending', zh: '透明度混合', note: '按由近及远深度顺序累加颜色与不透明度的像素合成方式' }
  ],
  outline: [
    { gist: '辐射场渲染的速度与画质权衡' },
    { gist: '从 SfM 稀疏点云初始化可微三维高斯与协方差分解' },
    { gist: '自适应密度控制：克隆、分裂、剪枝与不透明度重置' },
    { gist: 'GPU 分块可微光栅化与 1080p 实时新视角合成' }
  ]
}

const rows: Array<[string, string, Sentence[]]> = [
  [
    'Radiance field methods have recently revolutionized novel-view synthesis of scenes captured with multiple photos or videos.',
    '辐射场方法近年来彻底革新了基于多张照片或视频拍摄场景的新视角合成。',
    [
      { en: 'Radiance field methods have recently revolutionized novel-view synthesis', zh: '辐射场方法近年来彻底革新了新视角合成' },
      { en: 'of scenes captured with multiple photos or videos.', zh: '适用于由多张照片或视频拍摄的三维场景。' }
    ]
  ],
  [
    'However, achieving high visual quality still required neural networks that are costly to train and render, while faster methods inevitably traded speed for quality.',
    '然而，要实现高视觉质量，仍然需要训练和渲染开销高昂的神经网络，而更快的方法往往不可避免地以牺牲画质来换取速度。',
    [
      { en: 'However, achieving high visual quality still required neural networks that are costly to train and render,', zh: '然而，要实现高视觉质量，仍然需要训练和渲染开销高昂的神经网络，' },
      { en: 'while faster methods inevitably traded speed for quality.', zh: '而更快的方法往往不可避免地以牺牲画质来换取速度。' }
    ]
  ],
  [
    'We represent the scene with anisotropic 3D Gaussians initialized from sparse Structure-from-Motion points, preserving the desirable properties of continuous volumetric radiance fields while avoiding unnecessary computation in empty space.',
    '我们采用从运动恢复结构稀疏点云初始化的各向异性三维高斯来表示场景，既保留了连续体素辐射场的优良特性，又避免了在空白空间中的无效计算。',
    [
      { en: 'We represent the scene with anisotropic 3D Gaussians initialized from sparse Structure-from-Motion points,', zh: '我们采用从运动恢复结构稀疏点云初始化的各向异性三维高斯来表示场景，' },
      { en: 'preserving the desirable properties of continuous volumetric radiance fields', zh: '既保留了连续体素辐射场的优良特性，' },
      { en: 'while avoiding unnecessary computation in empty space.', zh: '又避免了在空白空间中的无效计算。' }
    ]
  ],
  [
    'Each 3D Gaussian is defined by a world-space position, a 3D covariance matrix, an opacity value, and spherical harmonics coefficients that capture view-dependent color.',
    '每个三维高斯由世界空间中的位置、三维协方差矩阵、不透明度以及用于表征视角相关颜色的球谐系数共同定义。',
    [
      { en: 'Each 3D Gaussian is defined by a world-space position, a 3D covariance matrix, an opacity value,', zh: '每个三维高斯由世界空间中的位置、三维协方差矩阵和不透明度定义，' },
      { en: 'and spherical harmonics coefficients that capture view-dependent color.', zh: '并结合球谐系数来表征随视角变化的颜色。' }
    ]
  ],
  [
    'To guarantee physically meaningful positive semi-definite covariance during gradient descent, we factorize the covariance matrix into a rotation quaternion and a 3D scaling vector.',
    '为保证梯度下降过程中协方差矩阵始终保持具有物理意义的半正定性，我们将协方差矩阵分解为旋转四元数与三维缩放向量。',
    [
      { en: 'To guarantee physically meaningful positive semi-definite covariance during gradient descent,', zh: '为保证梯度下降过程中协方差矩阵始终保持具有物理意义的半正定性，' },
      { en: 'we factorize the covariance matrix into a rotation quaternion and a 3D scaling vector.', zh: '我们将协方差矩阵分解为旋转四元数与三维缩放向量。' }
    ]
  ],
  [
    'During training, we interleave optimization of all Gaussian attributes with adaptive density control, adjusting the number and distribution of primitives to accurately fit complex geometry.',
    '在训练过程中，我们将所有高斯属性的优化与自适应密度控制交替进行，动态调整基元的数量与分布以精确拟合复杂几何结构。',
    [
      { en: 'During training, we interleave optimization of all Gaussian attributes with adaptive density control,', zh: '在训练过程中，我们将所有高斯属性的优化与自适应密度控制交替进行，' },
      { en: 'adjusting the number and distribution of primitives to accurately fit complex geometry.', zh: '动态调整基元的数量与分布以精确拟合复杂几何结构。' }
    ]
  ],
  [
    'Regions with large view-space positional gradients indicate missing or overly coarse geometry: small Gaussians in under-reconstructed areas are cloned, whereas large Gaussians in over-reconstructed areas are split into smaller ones.',
    '视角空间位置梯度较大的区域表明几何缺失或过于粗糙：欠重建区域中的小高斯会被克隆，而过重建区域中的大高斯则会被分裂为更小的高斯。',
    [
      { en: 'Regions with large view-space positional gradients indicate missing or overly coarse geometry:', zh: '视角空间位置梯度较大的区域表明几何缺失或过于粗糙：' },
      { en: 'small Gaussians in under-reconstructed areas are cloned,', zh: '欠重建区域中的小高斯会被克隆，' },
      { en: 'whereas large Gaussians in over-reconstructed areas are split into smaller ones.', zh: '而过重建区域中的大高斯则会被分裂为更小的高斯。' }
    ]
  ],
  [
    'To keep the representation compact and eliminate floaters near input cameras, we periodically prune nearly transparent Gaussians and reset opacity values toward zero so only genuinely useful primitives recover.',
    '为保持场景表示紧凑并消除靠近输入相机的悬浮伪影，我们会定期剪枝近乎透明的高斯，并将不透明度周期性重置至接近零，使真正有效的基元重新恢复。',
    [
      { en: 'To keep the representation compact and eliminate floaters near input cameras,', zh: '为保持场景表示紧凑并消除靠近输入相机的悬浮伪影，' },
      { en: 'we periodically prune nearly transparent Gaussians', zh: '我们会定期剪枝近乎透明的高斯，' },
      { en: 'and reset opacity values toward zero so only genuinely useful primitives recover.', zh: '并将不透明度周期性重置至接近零，使真正有效的基元重新恢复。' }
    ]
  ],
  [
    'For fast rendering and backpropagation, we project 3D Gaussians onto the image plane, split the screen into tiles, sort primitives by depth on the GPU, and composite pixels via front-to-back alpha blending.',
    '为了实现快速渲染与反向传播，我们将三维高斯投影到像平面并把屏幕划分为图块，在 GPU 上按深度对基元排序，再通过由近及远的透明度混合合成像素。',
    [
      { en: 'For fast rendering and backpropagation, we project 3D Gaussians onto the image plane, split the screen into tiles,', zh: '为了实现快速渲染与反向传播，我们将三维高斯投影到像平面并把屏幕划分为图块，' },
      { en: 'sort primitives by depth on the GPU,', zh: '在 GPU 上按深度对基元排序，' },
      { en: 'and composite pixels via front-to-back alpha blending.', zh: '再通过由近及远的透明度混合合成像素。' }
    ]
  ],
  [
    'Combining explicit 3D Gaussian primitives with visibility-aware splatting achieves state-of-the-art visual quality while maintaining competitive training times and real-time rendering at 1080p resolution.',
    '将显式三维高斯基元与可见性感知泼溅相结合，不仅在视觉质量上达到前沿水平，还兼具极具竞争力的训练耗时，并在 1080p 分辨率下实现实时渲染。',
    [
      { en: 'Combining explicit 3D Gaussian primitives with visibility-aware splatting', zh: '将显式三维高斯基元与可见性感知泼溅相结合，' },
      { en: 'achieves state-of-the-art visual quality', zh: '不仅在视觉质量上达到前沿水平，' },
      { en: 'while maintaining competitive training times and real-time rendering at 1080p resolution.', zh: '还兼具极具竞争力的训练耗时，并在 1080p 分辨率下实现实时渲染。' }
    ]
  ]
]

const pairs: ParaPair[] = rows.map(([en, zh, sentences], index) => ({
  id: `sample-${index + 1}`,
  en,
  zh,
  zhStatus: 'done',
  sentences
}))

export const SAMPLE_DOC: DocData = {
  id: 'builtin-3dgs-sample',
  title: profile.title,
  name: '3D 高斯泼溅：实时辐射场渲染（内置样例）',
  sourcePath: '',
  folderId: '',
  sourceFormat: 'txt',
  direction: 'en-zh',
  createdAt: 0,
  updatedAt: 0,
  pct: 0,
  lastParaIdx: 0,
  lastParaId: pairs[0].id,
  offsetRatio: 0,
  readMask: [],
  profile,
  pairsCount: pairs.length,
  translatedCount: pairs.length,
  translationStatus: 'done',
  pairs
}
