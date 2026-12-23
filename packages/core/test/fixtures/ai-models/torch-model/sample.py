import torch

from model import Net, NetConfig

model = Net(NetConfig())
model.load_state_dict(torch.load("out/ckpt.pt"))
model.eval()
y = model.generate(torch.zeros(1, 128), steps=10)
print(y)
